package server

import (
	"bufio"
	"context"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/adrijshikhar/binsight/internal/anomaly"
	"github.com/adrijshikhar/binsight/internal/store"
)

func TestSSEHeadersFlushBeforeFirstEvent(t *testing.T) {
	srv, ts := newTestServer(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatalf("SSE headers not flushed before event: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected SSE response: %s %q", resp.Status, resp.Header.Get("Content-Type"))
	}
	srv.sseMu.Lock()
	subscribers := len(srv.sseSubs)
	srv.sseMu.Unlock()
	if subscribers != 1 {
		t.Fatalf("subscribers = %d, want 1 before readiness", subscribers)
	}
	reader := bufio.NewReader(resp.Body)
	for _, want := range []string{": connected\n", "\n"} {
		line, err := reader.ReadString('\n')
		if err != nil || line != want {
			t.Fatalf("readiness line = %q, error = %v; want %q", line, err, want)
		}
	}
	srv.broadcast(`{"type":"index_done","file_id":42}`)
	line, err := reader.ReadString('\n')
	if err != nil || line != "data: {\"type\":\"index_done\",\"file_id\":42}\n" {
		t.Fatalf("event line = %q, error = %v", line, err)
	}
}

type slowFindingsRule struct {
	started chan struct{}
	resume  chan struct{}
	once    sync.Once
}

func (*slowFindingsRule) Name() string { return "slow" }
func (r *slowFindingsRule) Detect(_ *store.Store, id int64, thresholds anomaly.Thresholds) ([]*store.Anomaly, error) {
	r.once.Do(func() {
		close(r.started)
		<-r.resume
	})
	return []*store.Anomaly{{FileID: id, Detector: r.Name(), Threshold: thresholds.TxnRows, Severity: "high", Message: "slow rule"}}, nil
}

func TestThresholdChangeAfterIndexDoneSupersedesSlowRule(t *testing.T) {
	srv, s, path, data, _ := growServer(t)
	f, err := s.GetFileByPath(path)
	if err != nil {
		t.Fatal(err)
	}
	rule := &slowFindingsRule{started: make(chan struct{}), resume: make(chan struct{})}
	srv.eng = anomaly.New(rule)
	notifications := make(chan string, 32)
	srv.sseSubs[notifications] = struct{}{}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	scanned := make(chan error, 1)
	go func() { scanned <- srv.ScanAndIndex() }()
	select {
	case <-rule.started:
	case err := <-scanned:
		t.Fatalf("scan ended before detection: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("detection never started")
	}
	defer func() {
		select {
		case <-rule.resume:
		default:
			close(rule.resume)
		}
	}()
	signals := ""
	for len(notifications) > 0 {
		signals += <-notifications
	}
	if !strings.Contains(signals, `"append":true`) || !strings.Contains(signals, "index_done") || strings.Contains(signals, "anomalies_done") {
		t.Fatalf("premature completion: %s", signals)
	}
	pending, err := s.ReadFindings(t.Context(), f.ID, "")
	if err != nil || pending.Status != store.FindingsLoading {
		t.Fatalf("status between index and detection: %+v %v", pending, err)
	}
	putSettings(t, srv, `{"anomaly":{"txn_rows":47}}`, http.StatusOK)
	invalid, err := s.ReadFindings(t.Context(), f.ID, "")
	if err != nil || invalid.Status == store.FindingsReady || invalid.Version == pending.Version {
		t.Fatalf("old thresholds still current: %+v, %v", invalid, err)
	}
	close(rule.resume)
	if err := <-scanned; err != nil {
		t.Fatal(err)
	}
	timer := time.After(5 * time.Second)
	for {
		select {
		case msg := <-notifications:
			if strings.Contains(msg, "anomalies_done") {
				result, err := s.ReadFindings(t.Context(), f.ID, "")
				if err != nil || result.Status != store.FindingsReady || result.Version == invalid.Version || len(result.Values) != 1 || result.Values[0].Threshold != 47 {
					t.Fatalf("completion advertised superseded results: %+v, %v", result, err)
				}
				return
			}
		case <-timer:
			t.Fatal("did not receive completion for current thresholds")
		}
	}
}

package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/adrijshikhar/binsight/internal/anomaly"
	"github.com/adrijshikhar/binsight/internal/store"
)

type findingsRule struct{ fail bool }

func (d findingsRule) Name() string {
	if d.fail {
		return "unavailable"
	}
	return "working"
}

func (d findingsRule) Detect(_ *store.Store, id int64, _ anomaly.Thresholds) ([]*store.Anomaly, error) {
	if d.fail {
		return nil, errors.New("internal rule detail")
	}
	return []*store.Anomaly{{FileID: id, Detector: d.Name(), Severity: "high", Message: "test finding"}}, nil
}

func TestFindingsReadinessAndLegacyResponses(t *testing.T) {
	srv, s, path, _, _ := growServer(t)
	f, err := s.GetFileByPath(path)
	if err != nil {
		t.Fatal(err)
	}
	events := make(chan string, 16)
	srv.sseSubs[events] = struct{}{}
	read := func(extra string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		srv.handleAnomalies(w, httptest.NewRequest("GET", "/api/anomalies?file="+itoa(f.ID)+extra, nil))
		return w
	}
	var previous store.Findings
	for _, tc := range []struct {
		name          string
		engine        *anomaly.Engine
		want          string
		values, count int
	}{
		{"success-zero", anomaly.New(), "ready", 0, 0},
		{"failed-without-data", anomaly.New(findingsRule{true}), "error", 0, 0},
		{"recovered", anomaly.New(findingsRule{}), "ready", 1, 1},
		{"failed-after-prior-data", anomaly.New(findingsRule{true}), "stale", 1, 0},
		{"partial", anomaly.New(findingsRule{}, findingsRule{true}), "partial", 1, 1},
		{"retry", anomaly.New(), "ready", 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv.eng = tc.engine
			err := srv.detect(f.ID)
			success := tc.want == "ready"
			if (err == nil) != success {
				t.Fatalf("detect error = %v", err)
			}
			signals := ""
			for len(events) > 0 {
				signals += <-events
			}
			if strings.Contains(signals, "anomalies_done") != success || strings.Contains(signals, "anomalies_error") == success {
				t.Fatalf("completion signals: %s", signals)
			}
			w := read("&include_status=1")
			var result store.Findings
			if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Status != tc.want || len(result.Values) != tc.values || result.Values == nil || result.Version == "" || result.Version == previous.Version {
				t.Fatalf("status response %d: %s", w.Code, w.Body.String())
			}
			if (!success && result.Error == "") || strings.Contains(w.Body.String(), "internal rule detail") {
				t.Fatalf("bad user-facing error: %s", w.Body.String())
			}
			if tc.want == "stale" && (result.UpdatedAt == "" || result.UpdatedAt != previous.UpdatedAt || result.Values[0].ID != previous.Values[0].ID) {
				t.Fatalf("did not preserve dated findings: %+v", result)
			}
			legacy := read("")
			if (legacy.Code == http.StatusOK) != success || (success && !strings.HasPrefix(legacy.Body.String(), "[")) {
				t.Fatalf("legacy response %d: %s", legacy.Code, legacy.Body.String())
			}
			sidebar := httptest.NewRecorder()
			srv.handleListFiles(sidebar, httptest.NewRequest("GET", "/api/files", nil))
			var files []store.FileFindings
			if json.Unmarshal(sidebar.Body.Bytes(), &files) != nil || len(files) != 1 || files[0].FindingsStatus != result.Status || files[0].FindingsVersion != result.Version || files[0].AnomalyCount != int64(tc.count) || files[0].FindingsUpdatedAt != result.UpdatedAt {
				t.Fatalf("sidebar mismatch: %s", sidebar.Body.String())
			}
			previous = result
		})
	}
}

package server

import (
	"bufio"
	"context"
	"net/http"
	"strings"
	"testing"
	"time"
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

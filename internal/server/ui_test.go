package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestUIOptions(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"index.html": "<html>UI</html>", "assets/app-Ab12cd34.js": "console.log(1)", "plain.js": "plain"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	srv := &Server{}
	for _, tc := range []struct {
		name         string
		opts         Options
		path, method string
		status       int
		body, cache  string
	}{
		{"directory", Options{UIDir: dir}, "/", "GET", 200, "UI", "no-cache"},
		{"navigation", Options{UIDir: dir}, "/files/123", "GET", 200, "UI", "no-cache"},
		{"head", Options{UIDir: dir}, "/", "HEAD", 200, "", "no-cache"},
		{"fingerprint", Options{UIDir: dir}, "/assets/app-Ab12cd34.js", "GET", 200, "console", "public, max-age=31536000, immutable"},
		{"plain", Options{UIDir: dir}, "/plain.js", "GET", 200, "plain", "no-cache"},
		{"asset directory", Options{UIDir: dir}, "/assets/", "GET", 404, "", ""},
		{"extensionless asset", Options{UIDir: dir}, "/assets/missing", "GET", 404, "", ""},
		{"missing asset", Options{UIDir: dir}, "/missing.js", "GET", 404, "", ""},
		{"api only precedence", Options{APIOnly: true, UIDir: filepath.Join(dir, "missing")}, "/", "GET", 404, "", ""},
		{"unknown api", Options{UIDir: dir}, "/api/missing", "GET", 404, "error", ""},
		{"unknown api root", Options{UIDir: dir}, "/api", "GET", 404, "error", ""},
		{"unknown api slash", Options{UIDir: dir}, "/api/", "GET", 404, "error", ""},
		{"unsupported method", Options{UIDir: dir}, "/api/files", "POST", 404, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, err := srv.HandlerWithOptions(tc.opts)
			if err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(tc.method, tc.path, nil)
			req.Host = "localhost:8080"
			w := httptest.NewRecorder()
			h.ServeHTTP(w, req)
			if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.body) || w.Header().Get("Cache-Control") != tc.cache {
				t.Fatalf("status=%d body=%q cache=%q", w.Code, w.Body.String(), w.Header().Get("Cache-Control"))
			}
			if tc.method == "HEAD" && w.Body.Len() != 0 {
				t.Fatal("HEAD has body")
			}
			if strings.HasPrefix(tc.path, "/api") && tc.status == 404 && !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
				t.Fatal("API error is not JSON")
			}
		})
	}
	for _, path := range []string{filepath.Join(dir, "missing"), filepath.Join(dir, "plain.js"), t.TempDir()} {
		if _, err := srv.HandlerWithOptions(Options{UIDir: path}); err == nil {
			t.Errorf("expected error for %q", path)
		}
	}
}

func TestExternalUIDoesNotFollowEscapingSymlinks(t *testing.T) {
	dir := t.TempDir()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("safe UI"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret.js"), []byte("private data"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.js"), filepath.Join(dir, "secret.js")); err != nil {
		t.Fatal(err)
	}
	h, err := (&Server{}).HandlerWithOptions(Options{UIDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "http://localhost/secret.js", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), "private data") {
		t.Fatalf("escaping symlink returned %d %q", rec.Code, rec.Body.String())
	}
}

func TestHealthOptions(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("index"), 0600); err != nil {
		t.Fatal(err)
	}
	h, err := (&Server{}).HandlerWithOptions(Options{UIDir: dir, Version: "v1.2.3"})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	req.Host = "localhost:8080"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	var got struct {
		Status  string `json:"status"`
		Version string `json:"version"`
		UIMode  string `json:"ui_mode"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || got.Status != "ok" || got.Version != "v1.2.3" || got.UIMode != "dir" {
		t.Fatalf("health: %d %+v", w.Code, got)
	}
}

func TestComposedHandlerSSE(t *testing.T) {
	srv, _ := newTestServer(t)
	h, err := srv.HandlerWithOptions(Options{Version: "test"})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(h)
	defer ts.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	events := startSSEListener(t, ctx, ts)
	waitForSSESub(t, srv)
	srv.broadcast(`{"type":"index_done","file_id":42}`)
	select {
	case id := <-events:
		if id != 42 {
			t.Fatalf("file ID = %d", id)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("SSE event was not flushed")
	}
}

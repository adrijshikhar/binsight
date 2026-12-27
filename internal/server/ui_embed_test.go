//go:build embed_ui

package server

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestEmbeddedUI(t *testing.T) {
	h, err := (&Server{}).HandlerWithOptions(Options{Version: "test"})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/api/health", nil)
	req.Host = "localhost"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	var health struct {
		UIMode string `json:"ui_mode"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &health); err != nil || health.UIMode != "embedded" {
		t.Fatalf("health: %s (%v)", w.Body, err)
	}
	req = httptest.NewRequest("GET", "/", nil)
	req.Host = "localhost"
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 200 || w.Body.Len() == 0 || w.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("embedded UI: %d %q", w.Code, w.Body.String())
	}
}

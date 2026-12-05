//go:build !embed_ui

package server

import (
	"encoding/json"
	"mime"
	"net/http"
	"testing"
)

func TestHealthEndpointDefaultAPIOnly(t *testing.T) {
	_, ts := newTestServer(t)
	resp, err := ts.Client().Get(ts.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/health returned %d, want %d", resp.StatusCode, http.StatusOK)
	}
	contentType := resp.Header.Get("Content-Type")
	if mediaType, _, err := mime.ParseMediaType(contentType); err != nil || mediaType != "application/json" {
		t.Fatalf("GET /api/health Content-Type = %q, want application/json", contentType)
	}

	var health struct {
		Status  string `json:"status"`
		Version string `json:"version"`
		UIMode  string `json:"ui_mode"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		t.Fatalf("decode GET /api/health: %v", err)
	}
	if health.Status != "ok" {
		t.Errorf("status = %q, want ok", health.Status)
	}
	if health.Version == "" {
		t.Error("version is empty")
	}
	if health.UIMode != "api-only" {
		t.Errorf("ui_mode = %q, want api-only", health.UIMode)
	}
}

package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/adrijshikhar/binsight/internal/config"
)

func TestGuardBrowser(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusTeapot) })
	h := guardBrowser(ok)

	tests := []struct {
		name    string
		host    string
		headers map[string]string
		want    int
	}{
		{"loopback ip", "127.0.0.1:8080", nil, http.StatusTeapot},
		{"localhost", "localhost:8080", nil, http.StatusTeapot},
		{"uppercase localhost", "LOCALHOST:8080", nil, http.StatusTeapot},
		{"ipv6 loopback", "[::1]:8080", nil, http.StatusTeapot},
		// DNS rebinding: the page is same-origin with us, so only Host betrays it.
		{"rebound hostname", "evil.com:8080", map[string]string{"Sec-Fetch-Site": "same-origin"}, http.StatusForbidden},
		{"lan address", "192.168.1.20:8080", nil, http.StatusForbidden},
		// CSRF: Host is legitimately ours; the fetch metadata gives it away.
		{"cross-site post", "127.0.0.1:8080", map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusForbidden},
		{"same-site post", "127.0.0.1:8080", map[string]string{"Sec-Fetch-Site": "same-site"}, http.StatusForbidden},
		{"same-origin fetch", "127.0.0.1:8080", map[string]string{"Sec-Fetch-Site": "same-origin"}, http.StatusTeapot},
		{"address-bar nav", "127.0.0.1:8080", map[string]string{"Sec-Fetch-Site": "none"}, http.StatusTeapot},
		// Origin fallback for browsers that omit Sec-Fetch-Site.
		{"foreign origin", "127.0.0.1:8080", map[string]string{"Origin": "http://evil.com"}, http.StatusForbidden},
		{"matching origin", "127.0.0.1:8080", map[string]string{"Origin": "http://127.0.0.1:8080"}, http.StatusTeapot},
		// The Vite dev proxy forwards :5173 as the Origin against a :8080 Host.
		{"dev proxy origin", "localhost:8080", map[string]string{"Origin": "http://localhost:5173"}, http.StatusTeapot},
		// curl and friends send neither header.
		{"no browser headers", "127.0.0.1:8080", nil, http.StatusTeapot},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest("POST", "/api/rescan", nil)
			req.Host = tt.host
			for k, v := range tt.headers {
				req.Header.Set(k, v)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tt.want {
				t.Fatalf("status = %d, want %d", rec.Code, tt.want)
			}
		})
	}
}

func TestDevCORS(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusTeapot) })
	protected, err := guardDevCORS(ok, "LOCALHOST", nil)
	if err != nil {
		t.Fatal(err)
	}
	badHost := httptest.NewRequest("GET", "/api/health", nil)
	badHost.Host = "evil.test"
	badResponse := httptest.NewRecorder()
	protected.ServeHTTP(badResponse, badHost)
	if badResponse.Code != http.StatusForbidden {
		t.Fatal("uppercase loopback bind did not protect Host")
	}
	protected, err = guardDevCORS(ok, "localhost.", nil)
	if err != nil {
		t.Fatal(err)
	}
	badResponse = httptest.NewRecorder()
	protected.ServeHTTP(badResponse, badHost)
	if badResponse.Code != http.StatusForbidden {
		t.Fatal("rooted loopback bind did not protect Host")
	}
	h, err := guardDevCORS(ok, "", []string{"http://localhost:5173"})
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, host, path, origin, site, method string
		want                                   int
		cors                                   bool
	}{
		{"allowed cross-site", "localhost:8080", "/api/health", "http://localhost:5173", "cross-site", "GET", 418, true},
		{"allowed same-site", "localhost:8080", "/api/events", "http://localhost:5173", "same-site", "GET", 418, true},
		{"preflight", "localhost:8080", "/api/settings", "http://localhost:5173", "cross-site", "OPTIONS", 204, true},
		{"unlisted", "localhost:8080", "/api/health", "http://evil.test", "cross-site", "GET", 403, false},
		{"static", "localhost:8080", "/", "http://localhost:5173", "cross-site", "GET", 403, false},
		{"encoded slash static", "localhost:8080", "/api%2fhealth", "http://localhost:5173", "cross-site", "GET", 403, false},
		{"bad host", "evil.test", "/api/health", "http://localhost:5173", "cross-site", "GET", 403, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(tt.method, tt.path, nil)
			r.Host = tt.host
			r.Header.Set("Origin", tt.origin)
			r.Header.Set("Sec-Fetch-Site", tt.site)
			if tt.method == "OPTIONS" {
				r.Header.Set("Access-Control-Request-Method", "PUT")
				r.Header.Set("Access-Control-Request-Headers", "content-type")
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != tt.want {
				t.Fatalf("status = %d, want %d", w.Code, tt.want)
			}
			if (w.Header().Get("Access-Control-Allow-Origin") == tt.origin) != tt.cors {
				t.Fatalf("CORS headers: %v", w.Header())
			}
			if tt.cors && !strings.Contains(w.Header().Get("Vary"), "Origin") {
				t.Fatal("missing Vary: Origin")
			}
			if w.Header().Get("Access-Control-Allow-Credentials") != "" {
				t.Fatal("credentials allowed")
			}
			if tt.name == "preflight" && (w.Header().Get("Access-Control-Allow-Methods") != "GET, HEAD, POST, PUT" || w.Header().Get("Access-Control-Allow-Headers") != "Content-Type") {
				t.Fatalf("preflight headers: %v", w.Header())
			}
		})
	}
	for _, origin := range []string{"*", "null", "http://example.com/path", "not-an-origin", "http://user@example.com", "https://*.example.com", "http://localhost:", "http://localhost:65536", "http://[bad]"} {
		if _, err := guardDevCORS(ok, "", []string{origin}); err == nil {
			t.Errorf("accepted %q", origin)
		}
	}
}

// The password must never leave the process, but the UI still needs to know
// one is stored.
func TestRedactSettings(t *testing.T) {
	cfg := config.Config{Stream: config.Stream{Host: "db", Password: "hunter2"}}

	got := redactSettings(cfg)
	if got.Stream.Password != "" {
		t.Fatalf("password leaked: %q", got.Stream.Password)
	}
	if !got.StreamPasswordSet {
		t.Fatal("stream_password_set should be true when a password is stored")
	}
	if cfg.Stream.Password != "hunter2" {
		t.Fatal("redactSettings mutated the caller's config")
	}
	if redactSettings(config.Config{}).StreamPasswordSet {
		t.Fatal("stream_password_set should be false when no password is stored")
	}
}

package server

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// The API is unauthenticated by design (see cmd/binsight/main.go). Binding
// loopback keeps other machines out, but it is no defence at all against the
// victim's own browser being aimed at us by a hostile page. Two distinct
// attacks arrive that way, and neither check below subsumes the other:
//
//   - DNS rebinding. The attacker page keeps its own origin (evil.com) and
//     re-points that hostname at 127.0.0.1, so it becomes same-origin with us
//     and can read every response — including decoded row data. Origin and
//     Sec-Fetch-Site both look same-origin and say nothing; only the Host
//     header still carries "evil.com". Hence the Host allowlist.
//   - CSRF. A cross-origin form POST is a CORS "simple request": no preflight,
//     so the browser sends it and the absent CORS policy never comes into
//     play. Here Host is legitimately ours and Origin / Sec-Fetch-Site are
//     what give it away.

// loopbackHost reports whether a Host-style "name[:port]" refers to this
// machine. Anything else in a Host header means we were reached under a name
// we do not answer to.
func loopbackHost(host string) bool {
	h, _, err := net.SplitHostPort(host)
	if err != nil {
		h = host // no port present
	}
	h = strings.Trim(h, "[]") // bare IPv6 literal
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// crossOrigin reports whether a page on another origin initiated the request.
// Sec-Fetch-Site is authoritative wherever present — every browser current
// enough to mount these attacks sends it, and non-browser clients do not.
// Origin is the fallback for the rest.
func crossOrigin(req *http.Request) bool {
	if s := req.Header.Get("Sec-Fetch-Site"); s != "" {
		return s == "cross-site" || s == "same-site"
	}
	origin := req.Header.Get("Origin")
	if origin == "" {
		return false // non-browser client, or a same-origin GET
	}
	u, err := url.Parse(origin)
	if err != nil {
		return true
	}
	// A loopback origin is another local page, already inside the trust
	// boundary — and it is what the Vite dev proxy forwards (:5173 → :8080).
	return u.Host != req.Host && !loopbackHost(u.Host)
}

// guardBrowser refuses requests a hostile web page could aim at this
// unauthenticated local server.
//
// The Host allowlist is dropped for a non-loopback bind: the operator has then
// deliberately exposed the server behind a trusted network or reverse proxy,
// where a non-loopback (or proxy-rewritten) Host is the norm. Making the check
// unsatisfiable there would just break the documented deployment.
func guardBrowser(next http.Handler) http.Handler {
	h, _ := guardDevCORS(next, os.Getenv("BINSIGHT_BIND"), nil)
	return h
}

func guardDevCORS(next http.Handler, bind string, origins []string) (http.Handler, error) {
	allowed := make(map[string]bool, len(origins))
	for _, origin := range origins {
		u, err := url.Parse(origin)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" || u.String() != origin || u.Hostname() == "" || strings.Contains(u.Host, "*") || strings.HasSuffix(u.Host, ":") {
			return nil, fmt.Errorf("invalid development CORS origin %q", origin)
		}
		if port := u.Port(); port != "" {
			n, err := strconv.Atoi(port)
			if err != nil || n < 1 || n > 65535 {
				return nil, fmt.Errorf("invalid development CORS origin %q", origin)
			}
		}
		allowed[origin] = true
	}
	checkHost := bind == "" || loopbackHost(bind) || strings.EqualFold(bind, "localhost.")
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if checkHost && !loopbackHost(req.Host) {
			respondError(w, http.StatusForbidden, "host not allowed")
			return
		}
		path := req.URL.EscapedPath()
		api := path == "/api" || strings.HasPrefix(path, "/api/")
		origin := req.Header.Get("Origin")
		if api && len(allowed) > 0 {
			w.Header().Add("Vary", "Origin")
		}
		permitted := api && allowed[origin]
		if crossOrigin(req) && !permitted {
			respondError(w, http.StatusForbidden, "cross-origin request refused")
			return
		}
		if permitted {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			method := req.Header.Get("Access-Control-Request-Method")
			if req.Method == http.MethodOptions && (method == "GET" || method == "HEAD" || method == "POST" || method == "PUT") {
				w.Header().Add("Vary", "Access-Control-Request-Method")
				w.Header().Add("Vary", "Access-Control-Request-Headers")
				w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, req)
	}), nil
}

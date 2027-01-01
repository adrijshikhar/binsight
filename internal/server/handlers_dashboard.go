package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/adrijshikhar/binsight/internal/store"
)

const dashboardQueryLimit = 64 << 10

func (srv *Server) handleDashboard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if len(r.URL.RawQuery) > dashboardQueryLimit {
		respondError(w, http.StatusRequestURITooLong, "dashboard request too large")
		return
	}
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(values) != 1 || len(values["request"]) != 1 {
		respondError(w, 400, "expected one dashboard request")
		return
	}
	var q store.DashboardRequest
	dec := json.NewDecoder(strings.NewReader(values.Get("request")))
	dec.DisallowUnknownFields()
	if dec.Decode(&q) != nil || dec.Decode(new(any)) != io.EOF {
		respondError(w, 400, "invalid dashboard JSON")
		return
	}
	data, err := srv.store.ReadDashboard(r.Context(), q)
	switch {
	case errors.Is(err, store.ErrDashboardInvalid) && data != nil:
		respondJSON(w, 400, map[string]any{"error": err.Error(), "sources": data.Sources, "limit": store.DashboardMaxSources})
	case errors.Is(err, store.ErrDashboardInvalid):
		respondError(w, 400, err.Error())
	case errors.Is(err, store.ErrDashboardStale):
		respondError(w, 409, err.Error())
	case err != nil:
		respondInternal(w, "read dashboard", err)
	default:
		respondJSON(w, 200, data)
	}
}

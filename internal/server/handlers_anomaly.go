package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"

	"github.com/adrijshikhar/binsight/internal/store"
)

var validSeverity = map[string]bool{
	"": true, "critical": true, "high": true, "medium": true, "low": true,
}

// Retain at most one small, immutable successful response across polls.
type findingsResponse struct {
	fileID     int64
	severity   string
	withStatus bool
	version    string
	body       []byte
}

func (res *findingsResponse) write(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	if _, err := w.Write(res.body); err != nil {
		log.Printf("write findings: %v", err)
	}
}

func (srv *Server) handleAnomalies(w http.ResponseWriter, r *http.Request) {
	fid, err := fileIDParam(r)
	if err != nil {
		respondError(w, http.StatusBadRequest, err.Error())
		return
	}
	query := r.URL.Query()
	sev := query.Get("severity")
	if !validSeverity[sev] {
		respondError(w, http.StatusBadRequest, "invalid severity filter")
		return
	}
	withStatus := query.Get("include_status") == "1"
	if last := srv.lastFindings.Load(); last != nil && last.fileID == fid && last.severity == sev && last.withStatus == withStatus {
		current, err := srv.store.FindingsCurrent(r.Context(), fid, last.version)
		if err != nil {
			respondInternal(w, "check findings version", err)
			return
		}
		if current {
			last.write(w)
			return
		}
		srv.lastFindings.CompareAndSwap(last, nil)
	}
	result, err := srv.store.ReadFindings(r.Context(), fid, sev)
	if errors.Is(err, sql.ErrNoRows) {
		respondError(w, http.StatusNotFound, "file not found")
		return
	}
	if err != nil {
		respondInternal(w, "list anomalies", err)
		return
	}
	if result.Status != store.FindingsReady {
		if withStatus {
			respondJSON(w, http.StatusOK, result)
			return
		}
		message := result.Error
		if message == "" {
			message = "Detection results are not current."
		}
		respondError(w, http.StatusServiceUnavailable, message)
		return
	}
	var value any = result.Values
	if withStatus {
		value = result
	}
	body, err := json.Marshal(value)
	if err != nil {
		respondInternal(w, "encode findings", err)
		return
	}
	body = append(body, '\n')
	response := &findingsResponse{fileID: fid, severity: sev, withStatus: withStatus, version: result.Version, body: body}
	if cap(body) <= 256<<10 {
		srv.lastFindings.Store(response)
	}
	response.write(w)
}

func (srv *Server) handleDetect(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		respondError(w, http.StatusBadRequest, "invalid file id")
		return
	}
	if _, err := srv.store.GetFile(id); err != nil {
		respondError(w, http.StatusNotFound, "file not found")
		return
	}
	if err := srv.detect(id); err != nil {
		respondInternal(w, "detect file", err)
		return
	}
	respondJSON(w, http.StatusOK, map[string]string{"status": "detection complete"})
}

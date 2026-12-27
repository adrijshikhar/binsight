package server

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/store"
)

func (srv *Server) handleListFiles(w http.ResponseWriter, r *http.Request) {
	files, err := srv.store.ListFiles()
	if err != nil {
		respondInternal(w, "list files", err)
		return
	}
	if files == nil {
		files = []*store.File{}
	}
	requests, err := srv.store.ReindexRequests()
	if err != nil {
		respondInternal(w, "reindex requests", err)
		return
	}
	summary, err := srv.store.AnomalyFileSummary()
	if err != nil {
		respondInternal(w, "anomaly file summary", err)
		return
	}
	for _, f := range files {
		if s, ok := summary[f.ID]; ok {
			f.AnomalyCount = s.Count
			f.AnomalyMaxSeverity = s.MaxSeverity
		}
	}
	for _, f := range files {
		if request, queued := requests[f.ID]; queued && f.State != store.FileStateStale && f.MagicOK {
			if request.Error == "" {
				f.State, f.Error = store.FileStateIndexing, ""
			} else {
				f.State, f.Error = store.FileStateError, request.Error
			}
		}
		f.Remote = srv.isSpoolPath(f.Path)
	}
	respondJSON(w, http.StatusOK, files)
}

func (srv *Server) handleReindex(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		respondError(w, http.StatusBadRequest, "invalid file id")
		return
	}
	if r.Context().Err() != nil {
		return
	}
	f, err := srv.store.GetFile(id)
	if err != nil {
		respondError(w, http.StatusNotFound, "file not found")
		return
	}
	if f.State == store.FileStateStale || !f.MagicOK {
		respondError(w, http.StatusConflict, "file is unavailable for re-indexing")
		return
	}
	if info, err := os.Stat(f.Path); err != nil || !info.Mode().IsRegular() {
		respondError(w, http.StatusConflict, "file is unavailable for re-indexing")
		return
	}
	decoder := srv.reg.ForRole(adapter.RoleIndexer)
	if decoder == nil {
		respondError(w, http.StatusServiceUnavailable, "indexer is unavailable")
		return
	}
	if err := srv.store.EnqueueReindex(r.Context(), id, decoder.Name()); err != nil {
		if r.Context().Err() != nil {
			return
		}
		if errors.Is(err, store.ErrReindexDecoderConflict) {
			respondError(w, http.StatusConflict, "Re-index is already queued with a different indexer. Wait for it to finish, then retry.")
			return
		}
		respondInternal(w, "queue reindex", err)
		return
	}
	srv.broadcast(fmt.Sprintf(`{"type":"index_queued","file_id":%d}`, id))
	srv.triggerScan()
	respondJSON(w, http.StatusAccepted, map[string]string{"status": "reindex scheduled"})
}

func (srv *Server) handleRescan(w http.ResponseWriter, r *http.Request) {
	srv.triggerScan()
	respondJSON(w, http.StatusAccepted, map[string]string{"status": "rescan scheduled"})
}

func (srv *Server) handleTypeCounts(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		respondError(w, http.StatusBadRequest, "invalid file id")
		return
	}
	counts, err := srv.store.EventTypeCounts(id)
	if err != nil {
		respondInternal(w, "event type counts", err)
		return
	}
	if counts == nil {
		counts = []*store.TypeCount{}
	}
	respondJSON(w, http.StatusOK, counts)
}

func (srv *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		respondError(w, http.StatusBadRequest, "invalid file id")
		return
	}
	m, err := srv.store.Metrics(id)
	if err != nil {
		if errors.Is(err, store.ErrFileNotFound) {
			respondError(w, http.StatusNotFound, "file not found")
			return
		}
		respondInternal(w, "file metrics", err)
		return
	}
	respondJSON(w, http.StatusOK, m)
}

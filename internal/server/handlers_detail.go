package server

import (
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/diffsvc"
	"github.com/adrijshikhar/binsight/internal/hexsvc"
	"github.com/adrijshikhar/binsight/internal/schema"
	"github.com/adrijshikhar/binsight/internal/store"
)

// errBadCoords flags a malformed {file}/{pos} path param (client error → 400).
var errBadCoords = errors.New("bad coords")

type eventRead struct {
	file   *store.File
	row    *store.EventRow
	source adapter.Source
	ref    store.EvidenceRef
}

func (e *eventRead) close() {
	if e.source.File != nil {
		e.source.File.Close()
	}
}

// eventCoords accepts legacy requests only when all guard parameters are
// absent. Incomplete or malformed references must never fall back to the
// legacy lookup.
func (srv *Server) eventCoords(r *http.Request) (*eventRead, error) {
	fid, err := strconv.ParseInt(r.PathValue("file"), 10, 64)
	if err != nil {
		return nil, fmt.Errorf("invalid file id: %w", errBadCoords)
	}
	pos, err := strconv.ParseInt(r.PathValue("pos"), 10, 64)
	if err != nil {
		return nil, fmt.Errorf("invalid pos: %w", errBadCoords)
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, errBadCoords
	}
	if !query.Has("index_generation") && !query.Has("index_revision") && !query.Has("event_id") {
		f, err := srv.store.GetFile(fid)
		if err != nil {
			return nil, fmt.Errorf("get file %d: %w", fid, err)
		}
		ev, err := srv.store.GetEventAt(fid, pos)
		if err != nil {
			return nil, fmt.Errorf("get event at file %d pos %d: %w", fid, pos, err)
		}
		return &eventRead{file: f, row: ev, source: adapter.Source{Path: f.Path}}, nil
	}
	rev, revErr := strconv.ParseInt(query.Get("index_revision"), 10, 64)
	id, idErr := strconv.ParseInt(query.Get("event_id"), 10, 64)
	if len(query["index_generation"]) != 1 || len(query["index_revision"]) != 1 || len(query["event_id"]) != 1 || revErr != nil || idErr != nil || rev <= 0 || id <= 0 {
		return nil, store.ErrStaleEvidence
	}
	ref := store.EvidenceRef{IndexGeneration: query.Get("index_generation"), FileID: fid, IndexRevision: rev, EventID: id, Offset: pos}
	f, ev, err := srv.store.ResolveEvidence(r.Context(), ref)
	if err != nil {
		return nil, err
	}
	reader, err := os.Open(f.Path)
	if err != nil {
		return nil, store.ErrStaleEvidence
	}
	if err := f.VerifyReader(reader); err != nil {
		reader.Close()
		return nil, store.ErrStaleEvidence
	}
	return &eventRead{file: f, row: ev, source: adapter.Source{Path: f.Path, File: reader}, ref: ref}, nil
}

// No SQLite transaction is held while a decoder runs. Recheck both the
// still-open input and the current publication before writing the response.
func (srv *Server) stillCurrent(w http.ResponseWriter, r *http.Request, e *eventRead) bool {
	if e.source.File == nil {
		return true
	}
	if err := e.file.VerifyReader(e.source.File); err != nil {
		respondCoordsError(w, store.ErrStaleEvidence)
		return false
	}
	if _, _, err := srv.store.ResolveEvidence(r.Context(), e.ref); err != nil {
		respondCoordsError(w, err)
		return false
	}
	return true
}

func respondCoordsError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrStaleEvidence):
		respondError(w, http.StatusConflict, "Event evidence has changed. Refresh the index and try again.")
	case errors.Is(err, errBadCoords):
		respondError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, sql.ErrNoRows):
		respondError(w, http.StatusNotFound, "not found")
	default:
		respondInternal(w, "event coords", err)
	}
}

func (srv *Server) handleEventDetail(w http.ResponseWriter, r *http.Request) {
	read, err := srv.eventCoords(r)
	if err != nil {
		respondCoordsError(w, err)
		return
	}
	defer read.close()
	f, evRow := read.file, read.row
	dec := srv.reg.ForRole(adapter.RoleDetail)
	if dec == nil {
		respondError(w, http.StatusServiceUnavailable, "no detail adapter configured")
		return
	}
	stream, err := dec.Decode(r.Context(), read.source,
		adapter.DecodeOpts{AtPos: uint64(evRow.Pos)})
	if err != nil {
		if !srv.stillCurrent(w, r, read) {
			return
		}
		respondInternal(w, "decode event", err)
		return
	}
	defer stream.Close()
	ev, err := stream.Next()
	if err != nil && !srv.stillCurrent(w, r, read) {
		return
	}
	if errors.Is(err, io.EOF) {
		respondError(w, http.StatusNotFound, "adapter found no event at pos")
		return
	}
	if err != nil {
		respondInternal(w, "decode event stream", err)
		return
	}
	if read.source.File != nil && (ev == nil || ev.Header.Pos != uint64(evRow.Pos)) {
		respondCoordsError(w, store.ErrStaleEvidence)
		return
	}
	srv.enrichColumnNames(ev, f.ID, evRow)
	if !srv.stillCurrent(w, r, read) {
		return
	}
	respondJSON(w, http.StatusOK, ev)
}

// enrichColumnNames fills decoded.ColumnNames from the persisted table schema
// when the event lacks FULL row metadata (ColumnNames empty). FULL metadata,
// when present, is never overridden. The fill is count-guarded: it applies only
// when the schema's column count exactly matches the event's column count
// (preferring the TABLE_MAP type count, else the widest row image).
func (srv *Server) enrichColumnNames(ev *schema.Event, fileID int64, evRow *store.EventRow) {
	if ev == nil {
		return
	}
	d := ev.Decoded
	if d == nil || len(d.ColumnNames) != 0 {
		return
	}
	db, table := d.DB, d.Table
	if db == "" || table == "" {
		if evRow != nil {
			db, table = evRow.DBName, evRow.TableName
		}
	}
	if table == "" {
		return
	}
	n := len(d.ColumnTypes)
	if n == 0 && len(d.Rows) > 0 {
		n = len(d.Rows[0].After)
		if len(d.Rows[0].Before) > n {
			n = len(d.Rows[0].Before)
		}
	}
	if names := schemaColumnNames(srv.store, fileID, db, table, n); names != nil {
		d.ColumnNames = names
	}
}

// schemaColumnNames returns the ordered column names for (fileID,db,table) only
// when a full-confidence schema exists and its column count equals n (n>0).
// Returns nil otherwise so callers leave ColumnNames empty.
func schemaColumnNames(st *store.Store, fileID int64, db, table string, n int) []string {
	if n <= 0 {
		return nil
	}
	cols, err := st.GetColumns(fileID, db, table)
	if err != nil || len(cols) != n {
		return nil
	}
	names := make([]string, n)
	for i, c := range cols {
		names[i] = c.Name
	}
	return names
}

func (srv *Server) handleEventHex(w http.ResponseWriter, r *http.Request) {
	read, err := srv.eventCoords(r)
	if err != nil {
		respondCoordsError(w, err)
		return
	}
	defer read.close()
	f, evRow := read.file, read.row
	off, err := parseInt64(r.URL.Query().Get("off"))
	if err != nil {
		respondError(w, http.StatusBadRequest, "invalid off")
		return
	}
	winLen, err := parseInt64(r.URL.Query().Get("len"))
	if err != nil {
		respondError(w, http.StatusBadRequest, "invalid len")
		return
	}
	var res *hexsvc.Result
	if read.source.File != nil {
		res, err = hexsvc.ReadEventFile(read.source.File, evRow.Pos, evRow.Size, f.ChecksumAlgo, off, winLen)
	} else {
		res, err = hexsvc.ReadEvent(f.Path, evRow.Pos, evRow.Size, f.ChecksumAlgo, off, winLen)
	}
	if !srv.stillCurrent(w, r, read) {
		return
	}
	if err != nil {
		respondInternal(w, "read event hex", err)
		return
	}
	respondJSON(w, http.StatusOK, res)
}

func (srv *Server) handleEventDiff(w http.ResponseWriter, r *http.Request) {
	read, err := srv.eventCoords(r)
	if err != nil {
		respondCoordsError(w, err)
		return
	}
	defer read.close()
	set := srv.reg.DiffSet()
	if len(set) == 0 {
		respondError(w, http.StatusServiceUnavailable, "diff set empty")
		return
	}
	res, err := diffsvc.DiffSource(r.Context(), set, read.source, uint64(read.row.Pos))
	if !srv.stillCurrent(w, r, read) {
		return
	}
	if err != nil {
		respondInternal(w, "diff event", err)
		return
	}
	respondJSON(w, http.StatusOK, res)
}

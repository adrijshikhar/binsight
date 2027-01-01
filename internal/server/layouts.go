package server

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/adrijshikhar/binsight/internal/store"
)

type layout struct {
	store.DashboardScope
	RelativeSeconds int                        `json:"relative_seconds,omitempty"`
	ID              string                     `json:"id,omitempty"`
	Revision        int                        `json:"revision,omitempty"`
	Name            string                     `json:"name"`
	Refresh         string                     `json:"refresh"`
	Panels          []store.DashboardPanelSpec `json:"panels"`
}

func (srv *Server) validateLayout(ctx context.Context, d *layout) error {
	d.Name = strings.TrimSpace(d.Name)
	if d.Name == "" || utf8.RuneCountInString(d.Name) > 80 || (d.ID == "") != (d.Revision == 0) || d.Revision < 0 {
		return errors.New("invalid dashboard name or revision")
	}
	if d.RelativeSeconds != 0 {
		if d.Range != nil {
			return errors.New("choose either a relative or absolute range")
		}
		switch d.RelativeSeconds {
		case 300, 900, 1800, 3600, 10800, 21600, 43200, 86400, 172800, 604800:
		default:
			return errors.New("invalid relative range")
		}
	}
	switch d.Refresh {
	case "paused", "index", "10s", "30s", "1m", "2m":
	default:
		return errors.New("invalid refresh mode")
	}
	q := store.DashboardRequest{DashboardScope: d.DashboardScope, Panels: d.Panels, Check: true}
	if len(q.Panels) == 0 {
		return errors.New("expected at least one panel")
	}
	if d.RelativeSeconds != 0 {
		// Starting one second before an hour maximizes buckets for every supported step.
		q.Range = &store.DashboardInterval{Start: 3599, End: 3599 + int64(d.RelativeSeconds)}
	}
	data, err := srv.store.ReadDashboard(ctx, q)
	if errors.Is(err, store.ErrDashboardInvalid) {
		return err
	}
	if err != nil {
		return errors.New("cannot verify source availability")
	}
	available := map[string]bool{}
	for _, f := range data.Sources {
		if f.State == store.FileStateReady {
			available[f.ID] = true
		}
	}
	ids := append([]string{}, d.Sources...)
	for _, p := range d.Panels {
		if strings.TrimSpace(p.Title) == "" || utf8.RuneCountInString(p.Title) > 80 {
			return errors.New("each panel needs a title of 1–80 characters")
		}
		ids = append(ids, p.Sources...)
	}
	for _, id := range ids {
		if !available[id] {
			return errors.New("a selected source is unavailable")
		}
	}
	return nil
}

// Keep user definitions outside the disposable event index. A single SQL
// statement claims the revision, including across concurrent server processes.
func openLayouts(ctx context.Context, dir string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", filepath.Join(dir, "dashboards.db")+"?_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	if _, err = db.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS layouts(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, definition TEXT NOT NULL)"); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}
func saveLayout(ctx context.Context, db *sql.DB, d layout) (layout, error) {
	if d.ID == "" {
		d.ID = rand.Text()
	}
	d.Revision++
	body, err := json.Marshal(d)
	if err != nil {
		return layout{}, err
	}
	var res sql.Result
	if d.Revision == 1 {
		res, err = db.ExecContext(ctx, "INSERT INTO layouts VALUES(?,1,?)", d.ID, string(body))
	} else {
		res, err = db.ExecContext(ctx, "UPDATE layouts SET revision=revision+1, definition=? WHERE id=? AND revision=?", string(body), d.ID, d.Revision-1)
	}
	if err != nil {
		return layout{}, err
	}
	n, err := res.RowsAffected()
	if err == nil && n != 1 {
		return layout{}, sql.ErrNoRows
	}
	return d, err
}
func listLayouts(ctx context.Context, db *sql.DB) ([]layout, error) {
	rows, err := db.QueryContext(ctx, "SELECT definition FROM layouts ORDER BY rowid")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []layout{}
	for rows.Next() {
		var raw string
		var d layout
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &d); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}
func (srv *Server) handleLayouts(w http.ResponseWriter, r *http.Request) {
	var d layout
	if r.Method == http.MethodPut {
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768))
		dec.DisallowUnknownFields()
		if dec.Decode(&d) != nil || dec.Decode(new(any)) != io.EOF {
			respondError(w, 400, "invalid dashboard definition")
			return
		}
		if err := srv.validateLayout(r.Context(), &d); err != nil {
			respondError(w, 400, err.Error())
			return
		}
	}
	ctx := r.Context()
	db, err := openLayouts(ctx, srv.cfg.DataDir)
	if err != nil {
		respondError(w, 500, "cannot open saved dashboards")
		return
	}
	defer db.Close()
	if r.Method != http.MethodPut {
		list, err := listLayouts(ctx, db)
		if err != nil {
			respondError(w, 500, "cannot load saved dashboards")
			return
		}
		respondJSON(w, 200, list)
		return
	}
	saved, err := saveLayout(ctx, db, d)
	if errors.Is(err, sql.ErrNoRows) {
		respondError(w, 409, "This dashboard was changed by another editor.")
		return
	}
	if err != nil {
		respondError(w, 500, "cannot save dashboard")
		return
	}
	respondJSON(w, 200, saved)
}

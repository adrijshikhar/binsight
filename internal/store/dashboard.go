package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

type DashboardInterval struct {
	Start int64 `json:"start"`
	End   int64 `json:"end"`
}

type DashboardScope struct {
	Range     *DashboardInterval `json:"range,omitempty"`
	Sources   []string           `json:"sources,omitempty"`
	Database  string             `json:"database,omitempty"`
	Table     string             `json:"table,omitempty"`
	Operation string             `json:"operation,omitempty"`
}

type DashboardPanelSpec struct {
	ID            string   `json:"id"`
	Metric        string   `json:"metric"`
	Title         string   `json:"title,omitempty"`
	Sources       []string `json:"sources,omitempty"`
	Bucket        int      `json:"bucket,omitempty"`
	Breakdown     string   `json:"breakdown,omitempty"`
	Visualization string   `json:"visualization,omitempty"`
	Markers       *bool    `json:"markers,omitempty"`
	Cursor        *bool    `json:"cursor,omitempty"`
	Width         string   `json:"width,omitempty"`
	Height        int      `json:"height,omitempty"`
}

type DashboardDetail struct {
	Panel    string `json:"panel"`
	Source   string `json:"source"`
	Database string `json:"database,omitempty"`
	Table    string `json:"table,omitempty"`
	Txn      string `json:"txn,omitempty"`
	Page     int    `json:"page,omitempty"`
}

type DashboardRequest struct {
	DashboardScope
	Panels   []DashboardPanelSpec `json:"panels"`
	Pin      *DashboardInterval   `json:"pin,omitempty"`
	Snapshot string               `json:"snapshot,omitempty"`
	Detail   *DashboardDetail     `json:"detail,omitempty"`
	Check    bool                 `json:"check,omitempty"`
}

type DashboardSource struct {
	ID     string             `json:"id"`
	Name   string             `json:"name"`
	FileID int64              `json:"file_id,string"`
	State  string             `json:"state"`
	Span   *DashboardInterval `json:"span,omitempty"`
}

type DashboardBucket struct {
	DashboardInterval
	Query      int64              `json:"query"`
	Insert     int64              `json:"insert"`
	Update     int64              `json:"update"`
	Delete     int64              `json:"delete"`
	Other      int64              `json:"other"`
	OtherTypes map[string]int64   `json:"other_types,omitempty"`
	Total      int64              `json:"total"`
	Rate       *float64           `json:"rate,omitempty"`
	Covered    int                `json:"covered"`
	Rates      map[string]float64 `json:"rates"`
	DDL        int64              `json:"ddl"`
	Findings   int64              `json:"findings"`
	Ref        *EvidenceRef       `json:"ref,omitempty"`
}

type DashboardFinding struct {
	ID        int64        `json:"id,string"`
	Severity  string       `json:"severity"`
	TS        int64        `json:"ts"`
	Statement string       `json:"statement"`
	Rule      string       `json:"rule"`
	Source    string       `json:"source"`
	File      string       `json:"file"`
	Txn       int64        `json:"txn,string,omitempty"`
	Ref       *EvidenceRef `json:"ref,omitempty"`
}

type DashboardTable struct {
	Database string `json:"database"`
	Table    string `json:"table"`
	Source   string `json:"source"`
	File     string `json:"file"`
	Insert   int64  `json:"insert"`
	Update   int64  `json:"update"`
	Delete   int64  `json:"delete"`
	Rows     int64  `json:"rows"`
}

type DashboardTransaction struct {
	Txn    int64       `json:"txn,string"`
	TS     int64       `json:"ts"`
	Source string      `json:"source"`
	File   string      `json:"file"`
	Bytes  int64       `json:"bytes"`
	Rows   int64       `json:"rows"`
	Ref    EvidenceRef `json:"ref"`
}

type DashboardMember struct {
	Size    int64       `json:"size"`
	TS      int64       `json:"ts"`
	Summary string      `json:"summary"`
	Type    string      `json:"type"`
	Ref     EvidenceRef `json:"ref"`
}

type DashboardPanel struct {
	Ordered      []DashboardMember      `json:"ordered,omitempty"`
	ID           string                 `json:"id"`
	Sources      []string               `json:"sources"`
	Error        string                 `json:"error,omitempty"`
	Partial      string                 `json:"partial,omitempty"`
	Buckets      []DashboardBucket      `json:"buckets"`
	Summary      DashboardBucket        `json:"summary"`
	Findings     []DashboardFinding     `json:"findings"`
	Tables       []DashboardTable       `json:"tables"`
	Transactions []DashboardTransaction `json:"transactions"`
	Total        int64                  `json:"total"`
	Untimed      int64                  `json:"untimed"`
}

type DashboardResponse struct {
	SourceLimit  int                    `json:"source_limit,omitempty"`
	Snapshot     string                 `json:"snapshot"`
	Range        DashboardInterval      `json:"range"`
	Sources      []DashboardSource      `json:"sources"`
	Panels       []DashboardPanel       `json:"panels"`
	Members      []DashboardMember      `json:"members,omitempty"`
	Transactions []DashboardTransaction `json:"transactions,omitempty"`
	More         bool                   `json:"more,omitempty"`
	Ordered      bool                   `json:"ordered,omitempty"`
}

const (
	dashboardPageSize   = 50
	dashboardMaxRange   = 366 * 86400
	DashboardMaxSources = 64
	dashboardMaxBuckets = 4096
)

var (
	ErrDashboardInvalid = errors.New("invalid dashboard request")
	ErrDashboardStale   = errors.New("dashboard changed, reload the dashboard")
)

func dashboardInvalid(reason string) error { return fmt.Errorf("%w: %s", ErrDashboardInvalid, reason) }

func validDashboardSources(ids []string) bool {
	if len(ids) > DashboardMaxSources {
		return false
	}
	for i, id := range ids {
		if strings.TrimSpace(id) == "" || len(id) > 128 || slices.Contains(ids[:i], id) {
			return false
		}
	}
	return true
}

func (span DashboardInterval) valid() bool {
	return span.Start >= 0 && span.End > span.Start && span.End <= 1<<32 && span.End-span.Start <= dashboardMaxRange
}

func (spec DashboardPanelSpec) chart() bool {
	return spec.Metric == "events" || spec.Metric == "throughput"
}

func (spec DashboardPanelSpec) step(span DashboardInterval) int64 {
	if spec.Bucket != 0 {
		return int64(spec.Bucket)
	}
	return max(1, (span.End-span.Start+119)/120)
}

func dashboardBudget(panels []DashboardPanelSpec, span DashboardInterval) error {
	var n int64
	for _, spec := range panels {
		if spec.chart() {
			step := spec.step(span)
			n += (span.End-1)/step - span.Start/step + 1
		}
	}
	if n > dashboardMaxBuckets {
		return dashboardInvalid("too many buckets, select a larger bucket or shorter interval")
	}
	return nil
}

func ValidateDashboard(q DashboardRequest) error {
	if len(q.Panels) > 12 || len(q.Panels) == 0 && !q.Check {
		return dashboardInvalid("expected 1 to 12 panels")
	}
	if !validDashboardSources(q.Sources) || len(q.Database) > 256 || len(q.Table) > 256 || !slices.Contains([]string{"", "insert", "update", "delete", "query", "other"}, q.Operation) {
		return dashboardInvalid("unsupported filter or source selection")
	}
	if q.Range != nil && !q.Range.valid() {
		return dashboardInvalid("invalid interval or range over 366 days")
	}
	if q.Pin != nil && (!q.Pin.valid() || q.Range != nil && (q.Pin.Start < q.Range.Start || q.Pin.End > q.Range.End)) {
		return dashboardInvalid("pin outside visible range")
	}
	if (q.Pin != nil || q.Detail != nil) && q.Snapshot == "" {
		return dashboardInvalid("a snapshot is required")
	}
	if q.Check && q.Detail != nil {
		return dashboardInvalid("cannot inspect during a snapshot check")
	}
	ids := map[string]bool{}
	for _, spec := range q.Panels {
		if strings.TrimSpace(spec.ID) == "" || len(spec.ID) > 128 || ids[spec.ID] || len(spec.Title) > 512 || spec.Title != "" && strings.TrimSpace(spec.Title) == "" {
			return dashboardInvalid("invalid panel ID or title")
		}
		ids[spec.ID] = true
		if !validDashboardSources(spec.Sources) || !slices.Contains([]string{"", "half", "full"}, spec.Width) || spec.Height != 0 && (spec.Height < 144 || spec.Height > 960) {
			return dashboardInvalid("invalid panel sources or size")
		}
		if !slices.Contains([]int{0, 1, 5, 10, 30, 60, 300, 3600}, spec.Bucket) || !slices.Contains([]string{"", "source", "type"}, spec.Breakdown) || !slices.Contains([]string{"", "line", "bars", "table"}, spec.Visualization) {
			return dashboardInvalid("invalid panel options")
		}
		if spec.Metric == "throughput" && spec.Breakdown == "type" || spec.Metric == "events" && spec.Breakdown == "source" {
			return dashboardInvalid("unsupported breakdown for metric")
		}
		if !spec.chart() && (!slices.Contains([]string{"transactions", "tables", "anomalies"}, spec.Metric) || spec.Visualization != "" && spec.Visualization != "table" || spec.Bucket != 0 || spec.Breakdown != "") {
			return dashboardInvalid("unsupported metric or chart options")
		}
	}
	if d := q.Detail; d != nil {
		if !ids[d.Panel] || d.Source == "" || d.Page < 0 || d.Page > 1000000 || len(d.Database) > 256 || len(d.Table) > 256 || d.Txn == "" && d.Table == "" {
			return dashboardInvalid("invalid detail selection")
		}
		if d.Txn != "" {
			if id, err := strconv.ParseInt(d.Txn, 10, 64); err != nil || id <= 0 {
				return dashboardInvalid("invalid transaction")
			}
		}
	}
	if q.Range != nil {
		return dashboardBudget(q.Panels, *q.Range)
	}
	return nil
}

// Unrelated files stay separate until there is evidence linking rotations.
// The database row ID and index generation can change during a rebuild.
func DashboardSourceID(path, fileIdentity string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(path+"\x00"+fileIdentity)))
}

type dashboardFile struct {
	DashboardSource
	generation                  string
	revision, version, boundary int64
	findings                    string
}

func (f dashboardFile) ref(id, pos int64) EvidenceRef {
	return EvidenceRef{IndexGeneration: f.generation, FileID: f.FileID, IndexRevision: f.revision, EventID: id, Offset: pos}
}

func dashboardFiles(ctx context.Context, tx *sql.Tx, generation string) ([]dashboardFile, error) {
	rows, err := tx.QueryContext(ctx, `SELECT f.id,f.path,f.file_identity,f.state,f.index_revision,f.dashboard_version,f.last_indexed_offset,
 COALESCE(fs.status,''),
 (SELECT e.ts FROM events e WHERE e.file_id=f.id AND f.state='ready' AND e.ts>0 AND e.pos+e.size<=f.last_indexed_offset ORDER BY e.ts LIMIT 1),
 (SELECT e.ts FROM events e WHERE e.file_id=f.id AND f.state='ready' AND e.ts>0 AND e.pos+e.size<=f.last_indexed_offset ORDER BY e.ts DESC LIMIT 1)
 FROM files f LEFT JOIN findings_status fs ON fs.file_id=f.id AND fs.dashboard_version=f.dashboard_version
 AND f.state='ready' AND fs.status IN ('ready','partial') ORDER BY f.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var files []dashboardFile
	for rows.Next() {
		var path, identity string
		var first, last sql.NullInt64
		f := dashboardFile{generation: generation}
		if err := rows.Scan(&f.FileID, &path, &identity, &f.State, &f.revision, &f.version, &f.boundary, &f.findings, &first, &last); err != nil {
			return nil, err
		}
		f.ID = DashboardSourceID(path, identity)
		f.Name = filepath.Base(path)
		if first.Valid {
			f.Span = &DashboardInterval{first.Int64, last.Int64 + 1}
		}
		files = append(files, f)
	}
	return files, rows.Err()
}

func (s *Store) ReadDashboard(ctx context.Context, q DashboardRequest) (*DashboardResponse, error) {
	if err := ValidateDashboard(q); err != nil {
		return nil, err
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	files, err := dashboardFiles(ctx, tx, s.IndexGeneration())
	if err != nil {
		return nil, err
	}
	out := &DashboardResponse{Sources: []DashboardSource{}, Panels: []DashboardPanel{}}
	h := sha256.New()
	fmt.Fprintln(h, s.IndexGeneration())
	all := []string{}
	available := map[string]dashboardFile{}
	selected := map[string]bool{}
	for _, f := range files {
		all = append(all, f.ID)
		out.Sources = append(out.Sources, f.DashboardSource)
		available[f.ID] = f
	}
	if len(all) > DashboardMaxSources {
		out.SourceLimit = DashboardMaxSources
	}
	scopes := make([][]string, len(q.Panels))
	defaults := q.Sources
	if len(defaults) == 0 {
		defaults = all
	}
	if len(q.Panels) == 0 {
		for _, id := range defaults {
			selected[id] = true
		}
	}
	for i, spec := range q.Panels {
		scopes[i] = spec.Sources
		if len(scopes[i]) == 0 {
			scopes[i] = defaults
		}
		for _, id := range scopes[i] {
			selected[id] = true
		}
	}
	if len(selected) > DashboardMaxSources {
		return out, dashboardInvalid(fmt.Sprintf("select at most %d sources", DashboardMaxSources))
	}
	for _, f := range files {
		if !selected[f.ID] {
			continue
		}
		fmt.Fprintln(h, f.ID, f.FileID, f.revision, f.version)
		if f.Span != nil {
			if out.Range.End == 0 || f.Span.Start < out.Range.Start {
				out.Range.Start = f.Span.Start
			}
			out.Range.End = max(out.Range.End, f.Span.End)
		}
	}
	out.Snapshot = fmt.Sprintf("%x", h.Sum(nil))
	if q.Snapshot != "" && q.Snapshot != out.Snapshot {
		return nil, ErrDashboardStale
	}
	if q.Range != nil {
		out.Range = *q.Range
	} else if out.Range.End == 0 {
		out.Range.End = 1
	} else if out.Range.End-out.Range.Start > dashboardMaxRange {
		out.Range.Start = out.Range.End - dashboardMaxRange
	}
	if q.Pin != nil && (q.Pin.Start < out.Range.Start || q.Pin.End > out.Range.End) {
		return nil, dashboardInvalid("pin outside visible range")
	}
	if err := dashboardBudget(q.Panels, out.Range); err != nil {
		return nil, err
	}
panels:
	for i, spec := range q.Panels {
		if d := q.Detail; d != nil && d.Panel == spec.ID && !slices.Contains(scopes[i], d.Source) {
			return nil, dashboardInvalid("detail outside panel sources")
		}
		if q.Check {
			continue
		}
		// Both chart types use the same event counts, rates and markers.
		if spec.chart() && (q.Detail == nil || q.Detail.Panel != spec.ID) {
			for j, previous := range out.Panels {
				other := q.Panels[j]
				if other.chart() && spec.step(out.Range) == other.step(out.Range) && slices.Equal(scopes[i], previous.Sources) {
					previous.ID = spec.ID
					out.Panels = append(out.Panels, previous)
					continue panels
				}
			}
		}
		panel := DashboardPanel{ID: spec.ID, Sources: scopes[i], Buckets: []DashboardBucket{}, Findings: []DashboardFinding{}, Tables: []DashboardTable{}, Transactions: []DashboardTransaction{}}
		panel.Summary.DashboardInterval = out.Range
		if q.Pin != nil {
			panel.Summary.DashboardInterval = *q.Pin
		}
		panel.Summary.Rates = map[string]float64{}
		var ready []dashboardFile
		for _, id := range scopes[i] {
			f, ok := available[id]
			if !ok {
				panel.Error = "A selected source is no longer available."
				break
			}
			if f.State != FileStateReady {
				panel.Partial = "Some sources are not ready."
				continue
			}
			if f.findings != FindingsReady && (spec.Metric == "anomalies" || spec.chart()) {
				panel.Partial = "Findings are incomplete or unavailable."
			}
			if spec.Metric != "anomalies" || f.findings != "" {
				ready = append(ready, f)
			}
		}
		if panel.Error == "" {
			if len(ready) == 0 {
				panel.Error = "No current data available for these sources."
			} else if err := out.readPanel(ctx, tx, q, spec, ready, &panel); err != nil {
				return nil, err
			}
		}
		out.Panels = append(out.Panels, panel)
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return out, nil
}

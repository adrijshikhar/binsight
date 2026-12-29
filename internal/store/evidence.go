package store

import (
	"context"
	"database/sql"
	"errors"
)

// EvidenceRef identifies a physical event across appends, full rebuilds and
// database recreations. Decimal strings preserve large offsets in browsers.
type EvidenceRef struct {
	IndexGeneration string `json:"index_generation"`
	FileID          int64  `json:"file_id,string"`
	IndexRevision   int64  `json:"index_revision,string"`
	EventID         int64  `json:"event_id,string"`
	Offset          int64  `json:"offset,string"`
}

var ErrStaleEvidence = errors.New("event evidence is no longer current")

// ResolveEvidence reads the file and event from one published SQLite
// snapshot. Callers reading binlog bytes must also verify the actual source
// with VerifyReader or VerifyPrefix. No database lock spans a file read.
func (s *Store) ResolveEvidence(ctx context.Context, ref EvidenceRef) (*File, *EventRow, error) {
	if ref.IndexGeneration != s.IndexGeneration() {
		return nil, nil, ErrStaleEvidence
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	f, err := scanFile(tx.QueryRowContext(ctx, `SELECT `+fileCols+` FROM files
		WHERE id=? AND index_revision=? AND state='ready'`, ref.FileID, ref.IndexRevision))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrStaleEvidence
	}
	if err != nil {
		return nil, nil, err
	}
	ev, err := scanEventRow(tx.QueryRowContext(ctx, `SELECT `+eventCols+` FROM events
		WHERE file_id=? AND id=? AND pos=? AND pos<? AND size<=?-pos`,
		ref.FileID, ref.EventID, ref.Offset, f.LastIndexedOffset, f.LastIndexedOffset))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrStaleEvidence
	}
	if err != nil {
		return nil, nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	return f, ev, nil
}

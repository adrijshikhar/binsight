package store

import (
	"context"
	"errors"
)

var ErrReindexDecoderConflict = errors.New("re-index is already queued for a different or unknown indexer")

type ReindexRequest struct {
	Error   string
	Decoder string
}

// EnqueueReindex only coalesces pending requests for the same decoder.
func (s *Store) EnqueueReindex(ctx context.Context, id int64, decoder string) error {
	result, err := s.DB.ExecContext(ctx, `INSERT INTO reindex_requests(file_id,error,decoder) VALUES (?, '', ?)
		ON CONFLICT(file_id) DO UPDATE SET error='', decoder=excluded.decoder
		WHERE reindex_requests.error<>'' OR reindex_requests.decoder=excluded.decoder`, id, decoder)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrReindexDecoderConflict
	}
	return nil
}

func (s *Store) ReindexRequests() (map[int64]ReindexRequest, error) {
	rows, err := s.DB.Query(`SELECT file_id,error,decoder FROM reindex_requests`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	requests := make(map[int64]ReindexRequest)
	for rows.Next() {
		var id int64
		var request ReindexRequest
		if err := rows.Scan(&id, &request.Error, &request.Decoder); err != nil {
			return nil, err
		}
		requests[id] = request
	}
	return requests, rows.Err()
}

func (s *Store) FailReindex(id int64, decoder, message string) (bool, error) {
	result, err := s.DB.Exec(`UPDATE reindex_requests SET error=? WHERE file_id=? AND error='' AND decoder=?`, message, id, decoder)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

func (s *Store) CompleteReindex(id int64, decoder string) error {
	_, err := s.DB.Exec(`DELETE FROM reindex_requests WHERE file_id=? AND error='' AND decoder=?`, id, decoder)
	return err
}

// ClearFailedReindex removes an obsolete failure after an independent full rebuild.
// A concurrent user retry changes error to empty and must remain queued.
func (s *Store) ClearFailedReindex(id int64) error {
	_, err := s.DB.Exec(`DELETE FROM reindex_requests WHERE file_id=? AND error<>''`, id)
	return err
}

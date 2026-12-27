package store

import "context"

// EnqueueReindex records durable intent, coalescing an existing request and
// clearing a previous failure when the user explicitly retries.
func (s *Store) EnqueueReindex(ctx context.Context, id int64) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO reindex_requests(file_id,error) VALUES (?, '')
		ON CONFLICT(file_id) DO UPDATE SET error=''`, id)
	return err
}

// ReindexRequests returns file IDs and their last failure; an empty error is pending.
func (s *Store) ReindexRequests() (map[int64]string, error) {
	rows, err := s.DB.Query(`SELECT file_id,error FROM reindex_requests`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	requests := make(map[int64]string)
	for rows.Next() {
		var id int64
		var message string
		if err := rows.Scan(&id, &message); err != nil {
			return nil, err
		}
		requests[id] = message
	}
	return requests, rows.Err()
}

func (s *Store) FailReindex(id int64, message string) error {
	_, err := s.DB.Exec(`UPDATE reindex_requests SET error=? WHERE file_id=? AND error=''`, message, id)
	return err
}

func (s *Store) CompleteReindex(id int64) error {
	_, err := s.DB.Exec(`DELETE FROM reindex_requests WHERE file_id=? AND error=''`, id)
	return err
}

// ClearFailedReindex removes an obsolete failure after an independent full rebuild.
// A concurrent user retry changes error to empty and must remain queued.
func (s *Store) ClearFailedReindex(id int64) error {
	_, err := s.DB.Exec(`DELETE FROM reindex_requests WHERE file_id=? AND error<>''`, id)
	return err
}

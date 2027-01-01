package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

const (
	FindingsReady   = "ready"
	FindingsLoading = "loading"
	FindingsPartial = "partial"
	FindingsError   = "error"
	FindingsStale   = "stale"
)

var ErrDetectionSuperseded = errors.New("detection was superseded by newer evidence or settings")

const findingsMigration = `
CREATE TABLE IF NOT EXISTS detection_config (
	id INTEGER PRIMARY KEY CHECK(id=1),
	revision INTEGER NOT NULL DEFAULT 0,
	thresholds TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO detection_config(id) VALUES (1);
CREATE TABLE IF NOT EXISTS findings_status (
	file_id INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
	dashboard_version INTEGER NOT NULL,
	index_revision INTEGER NOT NULL,
	config_revision INTEGER NOT NULL,
	status TEXT NOT NULL,
	error TEXT NOT NULL DEFAULT '',
	updated_at TEXT NOT NULL DEFAULT ''
);`

type Findings struct {
	Status    string     `json:"status"`
	Values    []*Anomaly `json:"values"`
	Error     string     `json:"error,omitempty"`
	UpdatedAt string     `json:"updated_at,omitempty"`
	Version   string     `json:"version"`
}

type DetectionRun struct {
	FileID         int64
	IndexRevision  int64
	Offset         int64
	Version        int64
	ConfigRevision int64
}

// Advance the revision and invalidate every affected dashboard together. A
// threshold change back to a previous value also supersedes outstanding runs.
func setThresholds(tx *sql.Tx, thresholds string) error {
	res, err := tx.Exec(`UPDATE detection_config SET thresholds=?,revision=revision+1 WHERE id=1 AND thresholds<>?`, thresholds, thresholds)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil || n == 0 {
		return err
	}
	_, err = tx.Exec(`UPDATE files SET dashboard_version=dashboard_version+1`)
	return err
}

// SaveDetectionConfig prevents an old detector from publishing between a
// durable settings write and invalidation of the affected snapshots.
func (s *Store) SaveDetectionConfig(config, thresholds string) error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`INSERT INTO settings(key,value_json) VALUES ('config',?)
		ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json`, config); err != nil {
		return err
	}
	if err = setThresholds(tx, thresholds); err != nil {
		return err
	}
	return tx.Commit()
}

// BeginDetection captures both revisions and publishes loading without
// removing the old results. Detectors run outside the SQLite transaction.
func (s *Store) BeginDetection(fileID int64, thresholds string) (DetectionRun, error) {
	run := DetectionRun{FileID: fileID}
	tx, err := s.DB.Begin()
	if err != nil {
		return run, err
	}
	defer tx.Rollback()
	if err = setThresholds(tx, thresholds); err != nil {
		return run, err
	}
	err = tx.QueryRow(`UPDATE files SET dashboard_version=dashboard_version+1
		WHERE id=? AND state='ready'
		RETURNING index_revision,last_indexed_offset,dashboard_version,(SELECT revision FROM detection_config WHERE id=1)`, fileID).
		Scan(&run.IndexRevision, &run.Offset, &run.Version, &run.ConfigRevision)
	if errors.Is(err, sql.ErrNoRows) {
		return run, ErrDetectionSuperseded
	}
	if err != nil {
		return run, err
	}
	if _, err = tx.Exec(`INSERT INTO findings_status(file_id,index_revision,dashboard_version,config_revision,status)
		VALUES (?,?,?,?,'loading')
		ON CONFLICT(file_id) DO UPDATE SET index_revision=excluded.index_revision,
		dashboard_version=excluded.dashboard_version,config_revision=excluded.config_revision,
		status='loading',error='',updated_at=CASE WHEN findings_status.index_revision=excluded.index_revision
		THEN findings_status.updated_at ELSE '' END`, fileID, run.IndexRevision, run.Version, run.ConfigRevision); err != nil {
		return run, err
	}
	return run, tx.Commit()
}

// PublishDetection atomically swaps the results, their readiness and the
// public version. On failure the retained rows keep their publication date.
func (s *Store) PublishDetection(run DetectionRun, values []*Anomaly, status, message string) error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int64
	err = tx.QueryRow(`UPDATE files SET dashboard_version=dashboard_version+1
		WHERE id=? AND state='ready' AND index_revision=? AND last_indexed_offset=?
		AND dashboard_version=? AND (SELECT revision FROM detection_config WHERE id=1)=?
		RETURNING dashboard_version`, run.FileID, run.IndexRevision, run.Offset, run.Version, run.ConfigRevision).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrDetectionSuperseded
	}
	if err != nil {
		return err
	}
	if status == FindingsError {
		_, err = tx.Exec(`UPDATE findings_status SET dashboard_version=?,error=?,
			status=CASE WHEN updated_at<>'' AND EXISTS(SELECT 1 FROM anomalies WHERE file_id=?) THEN 'stale' ELSE 'error' END
			WHERE file_id=?`, version, message, run.FileID, run.FileID)
	} else {
		for _, v := range values {
			if v == nil || v.FileID != run.FileID {
				return errors.New("finding belongs to another file")
			}
		}
		if _, err = tx.Exec("DELETE FROM anomalies WHERE file_id=?", run.FileID); err != nil {
			return err
		}
		if err = insertAnomalies(tx, values); err != nil {
			return err
		}
		_, err = tx.Exec(`UPDATE findings_status SET dashboard_version=?,status=?,error=?,updated_at=? WHERE file_id=?`,
			version, status, message, time.Now().UTC().Format(time.RFC3339Nano), run.FileID)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) findingsVersion(id, version int64) string {
	return fmt.Sprintf("%s:%d:%d", s.IndexGeneration(), id, version)
}

// A mismatch (re-index, append, schema or threshold change) immediately
// excludes the older findings even before the replacement run begins.
const findingsColumns = `
	CASE WHEN f.state IN ('error','stale') THEN 'stale'
		WHEN f.state<>'ready' THEN 'loading'
		WHEN fs.dashboard_version=f.dashboard_version THEN fs.status
		WHEN fs.index_revision=f.index_revision AND fs.updated_at<>'' THEN 'stale'
		ELSE 'loading' END,
	CASE WHEN fs.dashboard_version=f.dashboard_version THEN fs.error ELSE '' END,
	CASE WHEN fs.index_revision=f.index_revision THEN fs.updated_at ELSE '' END`

// FindingsCurrent checks a previously published response against the same
// file version used by detection, index and configuration updates.
func (s *Store) FindingsCurrent(ctx context.Context, id int64, version string) (bool, error) {
	var current int64
	err := s.DB.QueryRowContext(ctx, "SELECT dashboard_version FROM files WHERE id=? AND state='ready'", id).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil && s.findingsVersion(id, current) == version, err
}

func (s *Store) ReadFindings(ctx context.Context, id int64, severity string) (Findings, error) {
	result := Findings{Values: []*Anomaly{}}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	var version int64
	err = tx.QueryRowContext(ctx, `SELECT f.dashboard_version,`+findingsColumns+`
		FROM files f LEFT JOIN findings_status fs ON fs.file_id=f.id WHERE f.id=?`, id).
		Scan(&version, &result.Status, &result.Error, &result.UpdatedAt)
	if err != nil {
		return result, err
	}
	result.Version = s.findingsVersion(id, version)
	if result.UpdatedAt != "" {
		result.Values, err = listAnomalies(ctx, tx, id, severity)
		if err != nil {
			return result, err
		}
	}
	return result, tx.Commit()
}

// FileFindings pairs sidebar counts with their exact file and result version.
type FileFindings struct {
	*File
	FindingsStatus    string `json:"findings_status"`
	FindingsError     string `json:"findings_error,omitempty"`
	FindingsUpdatedAt string `json:"findings_updated_at,omitempty"`
	FindingsVersion   string `json:"findings_version"`
}

func (s *Store) FilesWithFindings(ctx context.Context) ([]*FileFindings, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `SELECT `+fileCols+` FROM files ORDER BY path`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	files := []*FileFindings{}
	byID := map[int64]*FileFindings{}
	for rows.Next() {
		f, err := scanFile(rows)
		if err != nil {
			return nil, err
		}
		v := &FileFindings{File: f, FindingsVersion: s.findingsVersion(f.ID, f.DashboardVersion)}
		files = append(files, v)
		byID[f.ID] = v
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT f.id,`+findingsColumns+`, COUNT(a.id), MIN(`+severityCase+`)
		FROM files f LEFT JOIN findings_status fs ON fs.file_id=f.id
		LEFT JOIN anomalies a ON a.file_id=f.id AND fs.dashboard_version=f.dashboard_version
			AND f.state='ready' AND fs.status IN ('ready','partial') GROUP BY f.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, count int64
		var status, message, updatedAt string
		var rank int
		if err := rows.Scan(&id, &status, &message, &updatedAt, &count, &rank); err != nil {
			return nil, err
		}
		f := byID[id]
		f.FindingsStatus, f.FindingsError, f.FindingsUpdatedAt = status, message, updatedAt
		f.AnomalyCount = count
		if count > 0 {
			f.AnomalyMaxSeverity = []string{"critical", "high", "medium", "low", "low"}[rank]
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return files, tx.Commit()
}

// DetectionMissing distinguishes an interrupted pass from an explicitly
// published failure. A rescan recovers interruptions without repeatedly
// retrying a failed detector or overwriting its diagnostic.
func (s *Store) DetectionMissing(fileID int64, thresholds string) (bool, error) {
	var missing bool
	err := s.DB.QueryRow(`SELECT NOT EXISTS (
		SELECT 1 FROM files f JOIN findings_status fs ON fs.file_id=f.id
		JOIN detection_config c ON c.id=1
		WHERE f.id=? AND f.dashboard_version=fs.dashboard_version
		AND fs.config_revision=c.revision AND c.thresholds=? AND fs.status<>'loading'
	)`, fileID, thresholds).Scan(&missing)
	return missing, err
}

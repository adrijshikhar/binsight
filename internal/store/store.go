// Package store is the SQLite index. Metadata only — no row values are
// stored; the binlog file remains the source of truth and the index is
// always disposable/rebuildable.
package store

import (
	"database/sql"

	_ "modernc.org/sqlite"
)

type Store struct {
	DB              *sql.DB
	indexGeneration string
}

// IndexGeneration distinguishes databases even when file, event and rebuild
// counters coincide. The immutable value is safe to use inside a read tx.
func (s *Store) IndexGeneration() string { return s.indexGeneration }

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)&_pragma=wal_autocheckpoint(900)&_pragma=synchronous(NORMAL)&_pragma=cache_size(-64000)&_pragma=temp_store(MEMORY)&_pragma=mmap_size(268435456)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	// modernc/sqlite: single writer; serialize all access to avoid SQLITE_BUSY.
	db.SetMaxOpenConns(1)
	s := &Store{DB: db}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) migrate() error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(migration); err != nil {
		return err
	}
	// Take the SQLite write lock before inspecting legacy columns. A second
	// opener must see either the entire upgrade or none of it.
	res, err := tx.Exec(`INSERT INTO index_metadata(id,index_generation)
		VALUES (1,lower(hex(randomblob(16)))) ON CONFLICT(id) DO NOTHING`)
	if err != nil {
		return err
	}
	created, err := res.RowsAffected()
	if err != nil {
		return err
	}
	for _, column := range []struct{ table, name, ddl string }{
		{"files", "index_revision", `ALTER TABLE files ADD COLUMN index_revision INTEGER NOT NULL DEFAULT 0`},
		{"files", "dashboard_version", `ALTER TABLE files ADD COLUMN dashboard_version INTEGER NOT NULL DEFAULT 1`},
		{"files", "schema_ready", `ALTER TABLE files ADD COLUMN schema_ready INTEGER NOT NULL DEFAULT 0`},
		{"files", "prefix_sha256", `ALTER TABLE files ADD COLUMN prefix_sha256 TEXT NOT NULL DEFAULT ''`},
		{"files", "file_identity", `ALTER TABLE files ADD COLUMN file_identity TEXT NOT NULL DEFAULT ''`},
		{"reindex_requests", "decoder", `ALTER TABLE reindex_requests ADD COLUMN decoder TEXT NOT NULL DEFAULT ''`},
	} {
		var count int
		if err := tx.QueryRow(`SELECT count(*) FROM pragma_table_info(?) WHERE name=?`, column.table, column.name).Scan(&count); err != nil {
			return err
		}
		if count == 0 {
			if _, err := tx.Exec(column.ddl); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec(findingsMigration); err != nil {
		return err
	}
	if created != 0 {
		// Legacy QUERY handling could publish an UPDATE or ROLLBACK as a
		// commit. Only a full decode can reconstruct the original boundaries.
		// The scanner rebuilds non-ready files, preserving any queued decoder.
		if _, err := tx.Exec(`UPDATE files SET state='indexing', last_indexed_offset=0,
			schema_ready=0, dashboard_version=dashboard_version+1 WHERE state='ready'`); err != nil {
			return err
		}
	}
	if err := tx.QueryRow(`SELECT index_generation FROM index_metadata WHERE id=1`).Scan(&s.indexGeneration); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) Close() error { return s.DB.Close() }

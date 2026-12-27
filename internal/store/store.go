// Package store is the SQLite index. Metadata only — no row values are
// stored; the binlog file remains the source of truth and the index is
// always disposable/rebuildable.
package store

import (
	"database/sql"

	_ "modernc.org/sqlite"
)

type Store struct {
	DB *sql.DB
}

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=cache_size(-64000)&_pragma=temp_store(MEMORY)&_pragma=mmap_size(268435456)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	// modernc/sqlite: single writer; serialize all access to avoid SQLITE_BUSY.
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(migration); err != nil {
		db.Close()
		return nil, err
	}
	for _, column := range []struct{ table, name, ddl string }{
		{"files", "index_revision", `ALTER TABLE files ADD COLUMN index_revision INTEGER NOT NULL DEFAULT 0`},
		{"reindex_requests", "decoder", `ALTER TABLE reindex_requests ADD COLUMN decoder TEXT NOT NULL DEFAULT ''`},
	} {
		var count int
		if err := db.QueryRow(`SELECT count(*) FROM pragma_table_info(?) WHERE name=?`, column.table, column.name).Scan(&count); err != nil {
			db.Close()
			return nil, err
		}
		if count == 0 {
			if _, err := db.Exec(column.ddl); err != nil {
				// Another opener may have added the column after our check.
				if checkErr := db.QueryRow(`SELECT count(*) FROM pragma_table_info(?) WHERE name=?`, column.table, column.name).Scan(&count); checkErr != nil || count == 0 {
					db.Close()
					return nil, err
				}
			}
		}
	}
	return &Store{DB: db}, nil
}

func (s *Store) Close() error { return s.DB.Close() }

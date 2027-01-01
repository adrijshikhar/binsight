package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestReindexQueueUpgradeAndCascade(t *testing.T) {
	path := filepath.Join(t.TempDir(), "existing.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	f := &File{Path: "/tmp/existing-binlog", MagicOK: true, State: FileStateReady}
	if err := s.UpsertFile(f); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(`DROP TABLE reindex_requests`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(`CREATE TABLE reindex_requests (file_id INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE, error TEXT NOT NULL DEFAULT '')`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(`INSERT INTO reindex_requests(file_id) VALUES (?)`, f.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(`ALTER TABLE files DROP COLUMN index_revision`); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	restored, err := s.GetFile(f.ID)
	if err != nil || restored.IndexRevision != 0 {
		t.Fatalf("legacy revision: %+v %v", restored, err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID, "new-decoder"); !errors.Is(err, ErrReindexDecoderConflict) {
		t.Fatalf("legacy pending conflict: %v", err)
	}
	if err := s.CompleteReindex(f.ID, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.FailReindex(f.ID, "", "old failure"); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.ClearFailedReindex(f.ID); err != nil {
		t.Fatal(err)
	}
	requests, err := s.ReindexRequests()
	if err != nil || len(requests) != 1 || requests[f.ID].Error != "" {
		t.Fatalf("queue: %v %v", requests, err)
	}
	if _, err := s.DB.Exec(`DELETE FROM files WHERE id=?`, f.ID); err != nil {
		t.Fatal(err)
	}
	requests, err = s.ReindexRequests()
	if err != nil || len(requests) != 0 {
		t.Fatalf("cascade: %v %v", requests, err)
	}
}

func TestOldDecoderCannotCompleteOrFailNewRequest(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "queue.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	f := &File{Path: "/tmp/queue-file", MagicOK: true, State: FileStateReady}
	if err := s.UpsertFile(f); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID, "A"); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID, "B"); !errors.Is(err, ErrReindexDecoderConflict) {
		t.Fatalf("conflict: %v", err)
	}
	if changed, err := s.FailReindex(f.ID, "A", "failure"); err != nil || !changed {
		t.Fatalf("fail A: %v %v", changed, err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID, "B"); err != nil {
		t.Fatal(err)
	}
	if err := s.CompleteReindex(f.ID, "A"); err != nil {
		t.Fatal(err)
	}
	if changed, err := s.FailReindex(f.ID, "A", "stale failure"); err != nil || changed {
		t.Fatalf("stale fail: %v %v", changed, err)
	}
	requests, err := s.ReindexRequests()
	if err != nil || requests[f.ID].Decoder != "B" || requests[f.ID].Error != "" {
		t.Fatalf("new request lost: %v %v", requests, err)
	}
}

func TestFullIndexRevisionAndReadyStatePublishAtomically(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "revision.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	f := &File{Path: "/tmp/revision-file", MagicOK: true, State: FileStateIndexing}
	if err := s.UpsertFile(f); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.Exec(`CREATE TRIGGER deny_revision BEFORE UPDATE OF index_revision ON files BEGIN SELECT RAISE(ABORT, 'denied'); END`); err != nil {
		t.Fatal(err)
	}
	f.State = FileStateReady
	if err := s.FinishFullIndex(f); err == nil {
		t.Fatal("expected finalization failure")
	}
	stored, err := s.GetFile(f.ID)
	if err != nil || stored.State != FileStateIndexing || stored.IndexRevision != 0 {
		t.Fatalf("partial publication: %+v %v", stored, err)
	}
}

func TestDedupePreservesPendingReindexOverFailure(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "dedupe.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	relative := "legacy-binlog.000001"
	absolute, err := filepath.Abs(relative)
	if err != nil {
		t.Fatal(err)
	}
	old := &File{Path: relative, MagicOK: true, State: FileStateReady}
	canonical := &File{Path: absolute, MagicOK: true, State: FileStateReady}
	if err := s.UpsertFile(old); err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertFile(canonical); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), canonical.ID, "old-decoder"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.FailReindex(canonical.ID, "old-decoder", "old failure"); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), old.ID, "new-decoder"); err != nil {
		t.Fatal(err)
	}
	if n, err := s.DedupeFiles(); err != nil || n != 1 {
		t.Fatalf("dedupe %d: %v", n, err)
	}
	requests, err := s.ReindexRequests()
	if err != nil || len(requests) != 1 || requests[canonical.ID].Error != "" || requests[canonical.ID].Decoder != "new-decoder" {
		t.Fatalf("request transfer: %v %v", requests, err)
	}
}

func TestDedupeReportsConflictingPendingIndexers(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "dedupe-conflict.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	abs, err := filepath.Abs("legacy-conflict.binlog")
	if err != nil {
		t.Fatal(err)
	}
	old := &File{Path: "legacy-conflict.binlog", MagicOK: true, State: FileStateReady}
	current := &File{Path: abs, MagicOK: true, State: FileStateReady}
	if err := s.UpsertFile(old); err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertFile(current); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), old.ID, "A"); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), current.ID, "B"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DedupeFiles(); err != nil {
		t.Fatal(err)
	}
	requests, err := s.ReindexRequests()
	if err != nil || requests[current.ID].Error == "" {
		t.Fatalf("conflict hidden: %v %v", requests, err)
	}
}

func TestGenerationAndLegacyUpgrade(t *testing.T) {
	path := filepath.Join(t.TempDir(), "upgrade.db")
	open := func() *Store {
		t.Helper()
		s, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { s.Close() })
		return s
	}

	legacy := open()
	f := &File{Path: "legacy", State: FileStateIndexing, LastIndexedOffset: 164}
	if err := legacy.UpsertFile(f); err != nil {
		t.Fatal(err)
	}
	if err := legacy.FinishFullIndex(f); err != nil {
		t.Fatal(err)
	}
	// Simulate a previous version which closed an explicit transaction at
	// UPDATE. The migration cannot infer its missing members from this row.
	if _, err := legacy.InsertTxn(&Txn{FileID: f.ID, StartPos: 4, EndPos: 164, CommitTS: 110, Status: "committed"}); err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.DB.Exec(`DROP TABLE index_metadata;
		ALTER TABLE files DROP COLUMN dashboard_version;
		ALTER TABLE files DROP COLUMN schema_ready;
		ALTER TABLE files DROP COLUMN prefix_sha256;
		ALTER TABLE files DROP COLUMN file_identity`); err != nil {
		t.Fatal(err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}

	first := open()
	generation := first.IndexGeneration()
	if generation == "" {
		t.Fatal("upgrade missing database generation")
	}
	invalid, err := first.GetFile(f.ID)
	if err != nil || invalid.State != FileStateIndexing || invalid.LastIndexedOffset != 0 || invalid.IndexRevision != 1 {
		t.Fatalf("legacy transaction still eligible for publication: %+v, %v", invalid, err)
	}
	if err := first.ClearFileIndex(f.ID); err != nil {
		t.Fatal(err)
	}
	invalid.LastIndexedOffset = 244
	if err := first.FinishFullIndex(invalid); err != nil {
		t.Fatal(err)
	}
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}
	second := open()
	ready, err := second.GetFile(f.ID)
	if err != nil || ready.State != FileStateReady || ready.IndexRevision != 2 || ready.LastIndexedOffset != 244 || ready.DashboardVersion != invalid.DashboardVersion || second.IndexGeneration() != generation {
		t.Fatalf("upgrade was repeated: %+v, %v", ready, err)
	}
	txns, err := second.ListTxns(f.ID)
	if err != nil || len(txns) != 0 {
		t.Fatalf("stale transactions: %+v, %v", txns, err)
	}
	if err := second.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	fresh := open()
	if fresh.IndexGeneration() == "" || fresh.IndexGeneration() == generation {
		t.Fatalf("recreated database reused %q", generation)
	}
}

func TestAppendPublicationAcrossRestarts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "append.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { s.Close() }()
	generation := s.IndexGeneration()
	f := &File{Path: "append", State: FileStateIndexing, LastIndexedOffset: 84}
	if err := s.UpsertFile(f); err != nil {
		t.Fatal(err)
	}
	if err := s.FinishFullIndex(f); err != nil {
		t.Fatal(err)
	}
	startVersion := f.DashboardVersion
	reopen := func(state string, offset int64) *File {
		t.Helper()
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		s, err = Open(path)
		if err != nil {
			t.Fatal(err)
		}
		current, err := s.GetFile(f.ID)
		if err != nil || current.State != state || current.LastIndexedOffset != offset || current.IndexRevision != 1 || current.DashboardVersion <= startVersion || s.IndexGeneration() != generation {
			t.Fatalf("restart at %s: %+v, %v", state, current, err)
		}
		return current
	}
	if err := s.DeleteIndexedFrom(f.ID, 84); err != nil {
		t.Fatal(err)
	}
	invalid := reopen(FileStateIndexing, 84)
	writeBatch := func() {
		t.Helper()
		if err := s.InsertEvents([]*EventRow{{FileID: f.ID, Pos: 84, EndPos: 164, TypeName: "WRITE_ROWS_V2"}}); err != nil {
			t.Fatal(err)
		}
	}
	writeBatch()
	reopen(FileStateIndexing, 84)
	// A failed publication must roll back the delta and leave the batch
	// unadvertised, even if the process exits before retrying.
	if _, err := s.DB.Exec(`CREATE TRIGGER deny_append BEFORE UPDATE OF last_indexed_offset ON files
		BEGIN SELECT RAISE(ABORT,'denied'); END`); err != nil {
		t.Fatal(err)
	}
	delta := []*TableStat{{FileID: f.ID, DBName: "shop", TableName: "orders", Inserts: 1, RowsTotal: 1}}
	f.LastIndexedOffset = 164
	if err := s.FinalizeAppend(f, delta); err == nil {
		t.Fatal("expected failure")
	}
	reopen(FileStateIndexing, 84)
	stats, err := s.ListTableStats(f.ID)
	if err != nil || len(stats) != 0 {
		t.Fatalf("unpublished deltas escaped: %+v, %v", stats, err)
	}
	if _, err := s.DB.Exec("DROP TRIGGER deny_append"); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteIndexedFrom(f.ID, 84); err != nil {
		t.Fatal(err)
	}
	writeBatch()
	if err := s.FinalizeAppend(f, delta); err != nil {
		t.Fatal(err)
	}
	startVersion = invalid.DashboardVersion
	published := reopen(FileStateReady, 164)
	if published.DashboardVersion != f.DashboardVersion {
		t.Fatalf("stale version: %+v", f)
	}
	stats, err = s.ListTableStats(f.ID)
	if err != nil || len(stats) != 1 || stats[0].Inserts != 1 {
		t.Fatalf("double-counted stats: %+v, %v", stats, err)
	}
	page, err := s.QueryEvents(EventFilter{FileID: f.ID})
	if err != nil || page.Total != 1 {
		t.Fatalf("double-counted rows: %+v, %v", page, err)
	}
}

package store

import (
	"context"
	"errors"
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

package store

import (
	"context"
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
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err := s.EnqueueReindex(context.Background(), f.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.FailReindex(f.ID, "old failure"); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), f.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.ClearFailedReindex(f.ID); err != nil {
		t.Fatal(err)
	}
	requests, err := s.ReindexRequests()
	if err != nil || len(requests) != 1 || requests[f.ID] != "" {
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
	if err := s.EnqueueReindex(context.Background(), canonical.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.FailReindex(canonical.ID, "old failure"); err != nil {
		t.Fatal(err)
	}
	if err := s.EnqueueReindex(context.Background(), old.ID); err != nil {
		t.Fatal(err)
	}
	if n, err := s.DedupeFiles(); err != nil || n != 1 {
		t.Fatalf("dedupe %d: %v", n, err)
	}
	requests, err := s.ReindexRequests()
	if err != nil || len(requests) != 1 || requests[canonical.ID] != "" {
		t.Fatalf("request transfer: %v %v", requests, err)
	}
}

package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestResolvePublishedEvidence(t *testing.T) {
	s := newTestStore(t)
	const pos int64 = 1<<53 + 7
	f := &File{Path: "log", State: FileStateIndexing, LastIndexedOffset: pos + 80}
	if err := s.UpsertFile(f); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertEvents([]*EventRow{
		{FileID: f.ID, Pos: pos, EndPos: pos + 80, Size: 80, TypeName: "QUERY"},
		{FileID: f.ID, Pos: pos + 80, EndPos: pos + 160, Size: 80, TypeName: "QUERY"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.FinishFullIndex(f); err != nil {
		t.Fatal(err)
	}
	row, err := s.GetEventAt(f.ID, pos)
	if err != nil {
		t.Fatal(err)
	}
	ref := EvidenceRef{IndexGeneration: s.IndexGeneration(), FileID: f.ID, IndexRevision: f.IndexRevision, EventID: row.ID, Offset: pos}
	body, err := json.Marshal(ref)
	if err != nil || !strings.Contains(string(body), `"offset":"9007199254740999"`) {
		t.Fatalf("unsafe encoded reference: %s, %v", body, err)
	}
	assertRejected := func(stale EvidenceRef) {
		t.Helper()
		gotFile, got, err := s.ResolveEvidence(t.Context(), stale)
		if !errors.Is(err, ErrStaleEvidence) || gotFile != nil || got != nil || s.DB.Stats().InUse != 0 {
			t.Fatalf("stale reference %+v resolved to %+v %+v, %v", stale, gotFile, got, err)
		}
	}
	for _, invalidate := range []func(*EvidenceRef){
		func(r *EvidenceRef) { r.IndexGeneration = "other" },
		func(r *EvidenceRef) { r.IndexRevision++ },
		func(r *EvidenceRef) { r.FileID++ },
		func(r *EvidenceRef) { r.EventID++ },
		func(r *EvidenceRef) { r.Offset++ },
		func(r *EvidenceRef) { r.Offset += 80; r.EventID++ }, // indexed but incomplete tail
	} {
		stale := ref
		invalidate(&stale)
		assertRejected(stale)
	}
	if err := s.BeginAppend(f); err != nil {
		t.Fatal(err)
	}
	assertRejected(ref)
	if err := s.FinalizeAppend(f, nil); err != nil {
		t.Fatal(err)
	}
	_, got, err := s.ResolveEvidence(t.Context(), ref)
	if err != nil || got.Pos != pos {
		t.Fatalf("lost published prefix across append: %+v, %v", got, err)
	}
	if err := s.DeleteFile(f.ID); err != nil {
		t.Fatal(err)
	}
	assertRejected(ref)
}

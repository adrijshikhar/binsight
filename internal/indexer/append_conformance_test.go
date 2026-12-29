package indexer

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/adapter/gomysql"
	"github.com/adrijshikhar/binsight/internal/schema"
	"github.com/adrijshikhar/binsight/internal/store"
)

// TestAppendConformanceCorpus runs the two-pass-equals-full oracle over every
// corpus fixture: MySQL 5.5→8.4 and MariaDB. Flavor coverage matters — GTID-
// vs BEGIN-opened txns, MariaDB LogPos=0 inline events, checksum variants.
//
// Two cut modes per fixture exercise complementary code paths:
//
//   - committed-cut: cut at a committed txn's EndPos. The prefix index has NO
//     open tail (boundary == prefix end), so IndexAppend's DeleteIndexedFrom is
//     a no-op and txn ids are never renumbered.
//   - midtxn-cut: cut INSIDE the middle committed txn (at its commit event's
//     Pos), leaving that txn OPEN in the prefix. The prefix index then has an
//     incomplete txn row plus indexed open-tail events ≥ boundary. IndexAppend
//     MUST delete that tail (DeleteIndexedFrom) and re-insert it with NEW txn
//     AUTOINCREMENT ids — exercising the delete path and the txn-ordinal
//     normalization in assertIndexesEqual.
func TestAppendConformanceCorpus(t *testing.T) {
	_, self, _, _ := runtime.Caller(0)
	pattern := filepath.Join(filepath.Dir(self), "..", "testdata", "corpus", "*", "*.binlog")
	fixtures, err := filepath.Glob(pattern)
	if err != nil || len(fixtures) == 0 {
		t.Skip("no corpus fixtures present")
	}

	for _, fx := range fixtures {
		fx := fx
		name := filepath.Base(filepath.Dir(fx)) + "/" + filepath.Base(fx)
		t.Run(name, func(t *testing.T) {
			data, err := os.ReadFile(fx)
			if err != nil {
				t.Fatal(err)
			}

			// Reference: single full pass. Reused by both cut-mode subtests.
			sA := newIndexerStore(t)
			fA := indexFixture(t, sA, fx)

			txns, err := sA.ListTxns(fA.ID)
			if err != nil {
				t.Fatal(err)
			}
			var committed []*store.Txn
			for _, tx := range txns {
				if tx.Status == "committed" {
					committed = append(committed, tx)
				}
			}
			if len(committed) < 2 {
				t.Skipf("%s: %d committed txns, need >=2 to split", name, len(committed))
			}
			mid := committed[len(committed)/2]

			// committed-cut: prefix ends exactly at the middle txn's EndPos, so
			// the prefix has no open tail and the prefix boundary == cut.
			t.Run("committed-cut", func(t *testing.T) {
				cut := mid.EndPos
				if cut <= 4 || cut >= int64(len(data)) {
					t.Skipf("%s: unusable committed cut %d (file %d bytes)", name, cut, len(data))
				}
				runTwoPass(t, sA, fA, data, cut, cut)
			})

			// midtxn-cut: cut at the Pos of the middle txn's commit event so the
			// prefix ends with that txn OPEN. The prefix boundary is the txn's
			// StartPos and the prefix carries an incomplete txn + open-tail
			// events; IndexAppend must delete and re-insert them.
			t.Run("midtxn-cut", func(t *testing.T) {
				cut := commitEventPos(t, sA, fA.ID, mid)
				if cut == 0 {
					t.Skipf("%s: could not locate commit event for middle txn", name)
				}
				if cut <= 4 || cut >= int64(len(data)) {
					t.Skipf("%s: unusable midtxn cut %d (file %d bytes)", name, cut, len(data))
				}
				runTwoPass(t, sA, fA, data, cut, mid.StartPos)
			})
		})
	}
}

// commitEventPos finds, in store sA's events for file fid, the event whose
// EndPos == txn.EndPos (its commit event) and returns that event's Pos. Cutting
// the file there yields a clean event boundary that leaves the txn open. Returns
// 0 if not located.
func commitEventPos(t *testing.T, sA *store.Store, fid int64, txn *store.Txn) int64 {
	t.Helper()
	page, err := sA.QueryEvents(store.EventFilter{FileID: fid, Limit: 1000})
	if err != nil {
		t.Fatal(err)
	}
	events := page.Events
	for page.NextCursor > 0 {
		page, err = sA.QueryEvents(store.EventFilter{FileID: fid, Limit: 1000, Cursor: page.NextCursor})
		if err != nil {
			t.Fatal(err)
		}
		events = append(events, page.Events...)
	}
	for _, e := range events {
		if e.EndPos == txn.EndPos {
			return e.Pos
		}
	}
	return 0
}

// runTwoPass performs the two-pass-equals-full oracle for one cut:
//
//  1. Write data[:cut] to a fresh file, full-index it into a fresh store sB.
//  2. Assert the prefix boundary == wantPrefixBoundary (proves the intended
//     open/closed-tail setup actually happened).
//  3. Grow the file to full content, bump fB.Size, run IndexAppend.
//  4. Assert the two-pass index equals the reference full index (sA/fA) and the
//     final boundaries match.
//
// committed-cut passes wantPrefixBoundary == cut (no open tail). midtxn-cut
// passes wantPrefixBoundary == mid.StartPos (the middle txn is left open, so its
// tail must be deleted and re-inserted by IndexAppend).
func runTwoPass(t *testing.T, sA *store.Store, fA *store.File, data []byte, cut, wantPrefixBoundary int64) {
	t.Helper()

	sB := newIndexerStore(t)
	grown := filepath.Join(t.TempDir(), "grow.binlog")
	if err := os.WriteFile(grown, data[:cut], 0o644); err != nil {
		t.Fatal(err)
	}
	fB := indexFixture(t, sB, grown)
	if fB.LastIndexedOffset != wantPrefixBoundary {
		t.Fatalf("prefix boundary = %d, want %d", fB.LastIndexedOffset, wantPrefixBoundary)
	}

	if err := os.WriteFile(grown, data, 0o644); err != nil {
		t.Fatal(err)
	}
	fB.Size = int64(len(data))
	sawDDL, err := New(sB, gomysql.New()).IndexAppend(context.Background(), fB, nil)
	if err != nil {
		t.Fatalf("IndexAppend: %v", err)
	}
	_ = sawDDL // correctness of the flag is covered by the server task

	assertIndexesEqual(t, sA, fA.ID, sB, fB.ID)
	if fB.LastIndexedOffset != fA.LastIndexedOffset {
		t.Fatalf("boundary: two-pass %d, full %d", fB.LastIndexedOffset, fA.LastIndexedOffset)
	}
}

// scriptedDecoder yields normalized events from an in-memory log, observing
// the same physical resume offset as the file decoder.
type scriptedDecoder struct {
	adapter.Decoder
	events []*schema.Event
}

type scriptedStream struct{ events []*schema.Event }

func (s *scriptedStream) Close() error { return nil }
func (s *scriptedStream) Next() (*schema.Event, error) {
	if len(s.events) == 0 {
		return nil, io.EOF
	}
	ev := s.events[0]
	s.events = s.events[1:]
	return ev, nil
}

func (d *scriptedDecoder) Decode(_ context.Context, src adapter.Source, _ adapter.DecodeOpts) (adapter.EventStream, error) {
	events := d.events
	for len(events) > 0 && events[0].Header.Pos < src.Offset {
		events = events[1:]
	}
	return &scriptedStream{events: events}, nil
}

func statementLog(ops ...string) []*schema.Event {
	var events []*schema.Event
	for i, sql := range ops {
		pos := uint64(4 + 80*i)
		ev := &schema.Event{
			Header:  schema.Header{Pos: pos, NextPos: pos + 80, Size: 80, TypeName: "QUERY", Timestamp: uint32(100 + i*10)},
			Decoded: &schema.Decoded{DB: "shop", SQL: sql},
		}
		switch sql {
		case "XID", "GTID":
			ev.Header.TypeName = sql
			ev.Decoded = nil
		case "WRITE_ROWS_V2":
			ev.Header.TypeName = sql
			ev.Decoded = &schema.Decoded{DB: "shop", Table: "orders", Rows: []schema.RowImage{{After: []any{1}}}}
		}
		events = append(events, ev)
	}
	return events
}

func TestTransactionTerminalEvent(t *testing.T) {
	const update = "UPDATE shop.orders SET x=1 WHERE id=1"
	for _, tc := range []struct {
		name, middle, end, status string
		commitTS, inserted        int64
	}{
		{"statement-rollback", update, "ROLLBACK", "rolled_back", 0, 0},
		{"row-rollback", "WRITE_ROWS_V2", "ROLLBACK", "rolled_back", 0, 0},
		{"statement-commit", update, "COMMIT", "committed", 120, 0},
		{"row-xid", "WRITE_ROWS_V2", "XID", "committed", 120, 1},
	} {
		for _, mode := range []string{"full", "split"} {
			t.Run(tc.name+"/"+mode, func(t *testing.T) {
				st := newIndexerStore(t)
				f := &store.File{Path: "synthetic", State: store.FileStateIndexing}
				if err := st.UpsertFile(f); err != nil {
					t.Fatal(err)
				}
				log := statementLog("BEGIN", tc.middle, tc.end, "BEGIN", "WRITE_ROWS_V2", "COMMIT")
				dec := &scriptedDecoder{gomysql.New(), log}
				ix := New(st, dec)
				if mode == "split" {
					dec.events = log[:2]
				}
				if err := ix.IndexFile(t.Context(), f, nil); err != nil {
					t.Fatal(err)
				}
				if mode == "split" {
					txns, err := st.ListTxns(f.ID)
					if err != nil || len(txns) != 1 || txns[0].Status != "incomplete" || f.LastIndexedOffset != 4 {
						t.Fatalf("open transaction at split: %+v, offset %d, err %v", txns, f.LastIndexedOffset, err)
					}
					dec.events = log
					if _, err := ix.IndexAppend(t.Context(), f, nil); err != nil {
						t.Fatal(err)
					}
				}
				txns, err := st.ListTxns(f.ID)
				if err != nil || len(txns) != 2 {
					t.Fatalf("transactions: %+v, %v", txns, err)
				}
				sizes, err := st.TxnByteSizes(f.ID)
				if err != nil {
					t.Fatal(err)
				}
				first, next := txns[0], txns[1]
				if first.Status != tc.status || first.EndPos != 244 || first.CommitTS != tc.commitTS || first.EventCount != 3 || sizes[first.ID] != 240 {
					t.Fatalf("first transaction %+v, bytes %d", first, sizes[first.ID])
				}
				if next.Status != "committed" || next.StartPos != 244 || next.CommitTS != 150 || next.RowsInserted != 1 || f.LastIndexedOffset != 484 {
					t.Fatalf("following transaction %+v, offset %d", next, f.LastIndexedOffset)
				}
				stats, err := st.ListTableStats(f.ID)
				if err != nil || len(stats) != 1 || stats[0].Inserts != 1+tc.inserted {
					t.Fatalf("committed changes %+v, err %v", stats, err)
				}
			})
		}
	}
}

func TestStandaloneDDLAndSavepoint(t *testing.T) {
	st := newIndexerStore(t)
	f := &store.File{Path: "synthetic", State: store.FileStateIndexing}
	if err := st.UpsertFile(f); err != nil {
		t.Fatal(err)
	}
	dec := &scriptedDecoder{gomysql.New(), statementLog("CREATE TABLE shop.t (id INT)", "GTID", "DROP TABLE shop.t", "BEGIN", "ROLLBACK TO SAVEPOINT s1", " commit; ")}
	if err := New(st, dec).IndexFile(t.Context(), f, nil); err != nil {
		t.Fatal(err)
	}
	txns, err := st.ListTxns(f.ID)
	if err != nil || len(txns) != 2 || txns[0].CommitTS != 120 || txns[0].EventCount != 2 || txns[1].CommitTS != 150 || txns[1].EventCount != 3 {
		t.Fatalf("unexpected DDL or savepoint boundaries: %+v, %v", txns, err)
	}
}

func TestFreshIndexesDoNotShareEvidenceIdentity(t *testing.T) {
	var first [4]int64
	var ref store.EvidenceRef
	var size int64
	for i, name := range []string{"mysql-5.5-nogtid.binlog", "mysql-8.0-full-metadata.binlog"} {
		st := newIndexerStore(t)
		f := indexFixture(t, st, filepath.Join("..", "..", "samples", name))
		event, err := st.GetEventAt(f.ID, 4)
		if err != nil {
			t.Fatal(err)
		}
		id := [4]int64{f.ID, f.IndexRevision, event.ID, event.Pos}
		if i == 1 && (id != first || size == event.Size) {
			t.Fatalf("fixture no longer exercises a collision: %v (%d) / %v (%d)", first, size, id, event.Size)
		}
		if i == 1 {
			if _, _, err := st.ResolveEvidence(t.Context(), ref); !errors.Is(err, store.ErrStaleEvidence) {
				t.Fatalf("accepted a reference from a different database: %v", err)
			}
		}
		ref = store.EvidenceRef{IndexGeneration: st.IndexGeneration(), FileID: f.ID, IndexRevision: f.IndexRevision, EventID: event.ID, Offset: event.Pos}
		published, got, err := st.ResolveEvidence(t.Context(), ref)
		if err != nil || published.ID != f.ID || got.Size != event.Size || st.DB.Stats().InUse != 0 {
			t.Fatalf("resolving published evidence: %+v, %+v, %v", published, got, err)
		}
		first, size = id, event.Size
	}
}

func TestGuardIndexedPrefix(t *testing.T) {
	st := newIndexerStore(t)
	data, err := os.ReadFile(filepath.Join("..", "..", "samples", "mysql-5.5-nogtid.binlog"))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "log")
	write := func(name string, data []byte) {
		t.Helper()
		if err := os.WriteFile(name, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(path, data)
	f := indexFixture(t, st, path)
	original, err := st.GetFile(f.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := original.VerifyPrefix(); err != nil {
		t.Fatal(err)
	}
	first, err := st.GetEventAt(f.ID, 4)
	if err != nil {
		t.Fatal(err)
	}
	old, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()

	// Appending bytes does not invalidate an existing evidence reference.
	write(path, append(data, 0))
	if err := original.VerifyPrefix(); err != nil {
		t.Fatal(err)
	}

	// In-place rewrite of one timestamp without changing path or inode.
	data[4] ^= 1
	write(path, data)
	if !errors.Is(original.VerifyPrefix(), store.ErrSourceChanged) {
		t.Fatal("in-place rewrite accepted")
	}
	ix := New(st, gomysql.New())
	if _, err := ix.IndexAppend(t.Context(), f, nil); !errors.Is(err, store.ErrSourceChanged) {
		t.Fatalf("appended against a rewritten prefix: %v", err)
	}
	if err := ix.IndexFile(t.Context(), f, nil); err != nil {
		t.Fatal(err)
	}
	current, err := st.GetEventAt(f.ID, 4)
	if err != nil || current.TS == first.TS || current.ID == first.ID || f.IndexRevision != original.IndexRevision+1 || f.DashboardVersion <= original.DashboardVersion {
		t.Fatalf("rebuild did not replace identity: %+v, %+v, %v", f, current, err)
	}
	// Rename an identical copy over the path. The previously opened
	// descriptor now names a different physical file from the current one.
	write(path+".next", data)
	if err := os.Rename(path+".next", path); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(f.VerifyPrefix(), store.ErrSourceChanged) || !errors.Is(f.VerifyReader(old), store.ErrSourceChanged) {
		t.Fatal("accepted replaced file")
	}

	// Replacement after a decode but before publication must not turn the
	// old indexed events into a new ready revision.
	rev := f.IndexRevision
	err = ix.IndexFile(t.Context(), f, func(_ int64, _ int64, _ uint64) {
		data[4] ^= 1
		write(path, data)
	})
	if !errors.Is(err, store.ErrSourceChanged) {
		t.Fatalf("published replacement during decode: %v", err)
	}
	failed, err := st.GetFile(f.ID)
	if err != nil || failed.State != store.FileStateError || failed.IndexRevision != rev || failed.LastIndexedOffset != 0 {
		t.Fatalf("failed rebuild still available: %+v, %v", failed, err)
	}
}

func TestAppendBatchesInvalidateReadySnapshot(t *testing.T) {
	st := newIndexerStore(t)
	f := &store.File{Path: "synthetic", State: store.FileStateIndexing}
	if err := st.UpsertFile(f); err != nil {
		t.Fatal(err)
	}
	dec := &scriptedDecoder{gomysql.New(), statementLog("CREATE TABLE t (id INT)")}
	ix := New(st, dec)
	if err := ix.IndexFile(t.Context(), f, nil); err != nil {
		t.Fatal(err)
	}
	old := *f
	ops := make([]string, batchSize+2)
	ops[0] = "CREATE TABLE t (id INT)"
	for i := 1; i < len(ops); i++ {
		ops[i] = "SELECT 1"
	}
	dec.events = statementLog(ops...)
	var writing int64
	_, err := ix.IndexAppend(t.Context(), f, func(fileID, n int64, _ uint64) {
		if n != batchSize {
			return
		}
		during, err := st.GetFile(fileID)
		if err != nil || during.State != store.FileStateIndexing || during.DashboardVersion <= old.DashboardVersion || during.LastIndexedOffset != old.LastIndexedOffset {
			t.Fatalf("published an intermediate batch: %+v, %v", during, err)
		}
		writing = during.DashboardVersion
	})
	if err != nil || writing == 0 || f.IndexRevision != old.IndexRevision || f.DashboardVersion <= writing || f.State != store.FileStateReady || f.LastIndexedOffset <= old.LastIndexedOffset {
		t.Fatalf("append did not publish: %+v, %v", f, err)
	}
	if _, err := ix.IndexAppend(t.Context(), &old, nil); err == nil {
		t.Fatal("stale retry rewrote a published append")
	}
	current, err := st.GetFile(f.ID)
	if err != nil || current.State != store.FileStateReady || current.DashboardVersion != f.DashboardVersion {
		t.Fatalf("stale retry invalidated the file: %+v, %v", current, err)
	}
}

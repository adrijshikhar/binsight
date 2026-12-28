package store

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/adrijshikhar/binsight/internal/perftest"
)

func TestPerformancePages(t *testing.T) {
	s := newTestStore(t)
	id := seedEvents(t, s)
	filter := EventFilter{FileID: id, Tables: []string{"orders"}, Limit: 1}
	first, err := s.QueryEvents(filter)
	if err != nil {
		t.Fatal(err)
	}
	filter.Cursor = first.NextCursor
	second, err := s.QueryEvents(filter)
	if err != nil {
		t.Fatal(err)
	}
	if first.Total != 2 || first.NextCursor != 260 || len(first.Events) != 1 || first.Events[0].Pos != 260 ||
		second.Total != 2 || len(second.Events) != 1 || second.Events[0].Pos != 340 {
		t.Fatalf("orders pages with tied timestamps: first=%+v second=%+v", first, second)
	}

	page, err := s.QueryEvents(EventFilter{FileID: id, Tail: 2})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 0 || page.NextCursor != 0 || len(page.Events) != 2 || page.Events[0].Pos != 460 || page.Events[1].Pos != 500 {
		t.Fatalf("tail page: %+v", page)
	}
}

func TestPerformanceDBPath(t *testing.T) {
	t.Chdir(t.TempDir())
	root := t.TempDir()
	path := filepath.Join(root, "index.db")
	if err := os.WriteFile(path, []byte("scratch"), 0600); err != nil {
		t.Fatal(err)
	}
	check := func(dir, db string, valid bool) {
		t.Helper()
		t.Setenv("PERF_ROOT", dir)
		t.Setenv("PERF_DB", db)
		if got, err := perftest.DBPath(); (err == nil) != valid {
			t.Fatalf("root=%q db=%q got %q, %v, want valid=%v", dir, db, got, err, valid)
		}
	}
	check(root, path, true)
	check(t.TempDir(), path, false)
	check(root, root, false)
	for link, target := range map[string]string{"root-link": root, "db-link": path, filepath.Join(root, "alias"): path} {
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
	}
	check("root-link", path, false)
	check(root, "db-link", false)
	check(root, filepath.Join(root, "alias"), false)
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		sidecar := path + suffix
		if err := os.Symlink("missing", sidecar); err != nil {
			t.Fatal(err)
		}
		check(root, path, false)
		if err := os.Remove(sidecar); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(path, filepath.Join(root, "other.db")); err != nil {
		t.Fatal(err)
	}
	check(root, path, false)
}

func BenchmarkPerformanceSQL(b *testing.B) {
	if os.Getenv("PERF_DB") == "" {
		b.Skip("set PERF_DB, PERF_ROOT and PERF_FILE")
	}
	path, err := perftest.DBPath()
	if err != nil {
		b.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	f, err := s.GetFileByPath(os.Getenv("PERF_FILE"))
	if err != nil {
		b.Fatal(err)
	}
	if f.IndexedByAdapter != "go-mysql" || f.State != FileStateReady || f.LastIndexedOffset != f.Size {
		b.Fatalf("expected complete go-mysql index: %+v", f)
	}
	id := f.ID
	m, err := s.Metrics(id)
	if err != nil {
		b.Fatal(err)
	}
	if m.Events == 0 || len(m.Series) == 0 || len(m.LargestTxns) == 0 {
		b.Fatal("expected events, series and committed transactions")
	}
	tables, err := s.ListTableStats(id)
	if err != nil || len(tables) == 0 {
		b.Fatalf("missing tables: %v", err)
	}
	var cursor int64
	if err := s.DB.QueryRow("SELECT pos FROM events WHERE file_id=? ORDER BY pos LIMIT 1 OFFSET ?", id, m.Events*3/4-1).Scan(&cursor); err != nil {
		b.Fatal(err)
	}
	plans := os.Getenv("PERF_PLANS") == "1"
	for _, tc := range []struct {
		name   string
		filter EventFilter
	}{
		{"first", EventFilter{}},
		{"cursor75", EventFilter{Cursor: cursor}},
		{"tail", EventFilter{Tail: 500}},
		{"type", EventFilter{TypeNames: []string{"QUERY"}}},
		{"table", EventFilter{Tables: []string{tables[0].TableName}}},
		{"transaction", EventFilter{TxnIDs: []int64{m.LargestTxns[0].ID}}},
		{"literal", EventFilter{Q: "_"}},
	} {
		filter := tc.filter
		filter.FileID, filter.Limit = id, 500
		want, err := s.QueryEvents(filter)
		if err != nil || len(want.Events) == 0 {
			b.Fatalf("%s: expected a nonempty page: %v", tc.name, err)
		}
		if (tc.name == "first" || tc.name == "cursor75") && want.Total != m.Events {
			b.Fatalf("%s: total=%d metrics=%d", tc.name, want.Total, m.Events)
		}
		where, args := buildWhere(filter)
		if filter.Tail == 0 {
			count := "SELECT count(*) FROM events WHERE " + where
			if plans {
				explainRead(b, s, tc.name+"/count", count, args...)
			} else {
				benchmarkSQLRead(b, s, tc.name+"/count", want.Total, func() (int64, error) {
					var total int64
					err := s.DB.QueryRow(count, args...).Scan(&total)
					return total, err
				})
			}
		}

		// Mirror QueryEvents exactly, including the projection needed by scanEventRows.
		fetch := `SELECT id,file_id,pos,end_pos,size,ts,type_code,type_name,server_id,flags,
			COALESCE(txn_id,0),COALESCE(table_id,0),COALESCE(db_name,''),COALESCE(table_name,''),
			rows_count,summary,decode_confidence FROM events WHERE ` + where
		if filter.Tail > 0 {
			fetch += " ORDER BY pos DESC LIMIT ?"
			args = append(args, filter.Tail)
		} else {
			fetch += " AND pos > ? ORDER BY pos LIMIT ?"
			args = append(args, filter.Cursor, filter.Limit)
		}
		if plans {
			explainRead(b, s, tc.name+"/fetch", fetch, args...)
			continue
		}
		benchmarkSQLRead(b, s, tc.name+"/fetch", want, func() (*EventPage, error) {
			rows, err := s.DB.Query(fetch, args...)
			if err != nil {
				return nil, err
			}
			defer rows.Close()
			events, err := scanEventRows(rows)
			page := &EventPage{Events: events, Total: want.Total}
			if filter.Tail > 0 {
				slices.Reverse(events)
			} else if len(events) == filter.Limit {
				page.NextCursor = events[len(events)-1].Pos
			}
			return page, err
		})
	}
	if plans {
		explainRead(b, s, "series", `SELECT (ts-?)/? AS b, type_name, count(*), COALESCE(sum(size),0)
			FROM events WHERE file_id=? GROUP BY b, type_name ORDER BY b`, m.FirstTS, (m.SpanSec+metricsBuckets)/metricsBuckets, id)
		explainRead(b, s, "metrics/by-type", `SELECT type_name, count(*), COALESCE(sum(size),0)
			FROM events WHERE file_id=? GROUP BY type_name ORDER BY sum(size) DESC, type_name`, id)
		explainRead(b, s, "type-counts", `SELECT type_name, count(*), COALESCE(sum(rows_count),0)
			FROM events WHERE file_id=? GROUP BY type_name ORDER BY count(*) DESC, type_name`, id)
		explainRead(b, s, "transactions", `SELECT id,file_id,gtid,start_pos,end_pos,start_ts,commit_ts,
			event_count,rows_inserted,rows_updated,rows_deleted,status FROM txns WHERE file_id=? ORDER BY start_pos`, id)
		return
	}
	benchmarkSQLRead(b, s, "metrics", m, func() (*FileMetrics, error) { return s.Metrics(id) })
	benchmarkSQLRead(b, s, "series", m.Series, func() ([]Bucket, error) {
		out := &FileMetrics{FirstTS: m.FirstTS, LastTS: m.LastTS, Series: make([]Bucket, 0, metricsBuckets)}
		err := s.metricsSeries(id, out)
		return out.Series, err
	})
}

func benchmarkSQLRead[T any](b *testing.B, s *Store, name string, want T, read func() (T, error)) {
	b.Run(name, func(b *testing.B) {
		check := func(got T, err error) {
			if err != nil {
				b.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				b.Fatal("read differs from production result")
			}
		}
		check(read())
		before := s.DB.Stats()
		for b.Loop() {
			start := time.Now()
			got, err := read()
			elapsed := time.Since(start)
			b.StopTimer()
			after := s.DB.Stats()
			check(got, err)
			b.Logf("sample action=%s ns=%d waits=%d wait_ns=%d", b.Name(), elapsed.Nanoseconds(), after.WaitCount-before.WaitCount, (after.WaitDuration - before.WaitDuration).Nanoseconds())
			before = after
			b.StartTimer()
		}
	})
}

func explainRead(b *testing.B, s *Store, name, query string, args ...any) {
	rows, err := s.DB.Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		b.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			b.Fatal(err)
		}
		b.Logf("plan %s: %s", name, detail)
	}
	if err := rows.Err(); err != nil {
		b.Fatal(err)
	}
}

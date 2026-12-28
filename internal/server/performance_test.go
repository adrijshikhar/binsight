package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/adapter/gomysql"
	"github.com/adrijshikhar/binsight/internal/config"
	"github.com/adrijshikhar/binsight/internal/hexsvc"
	"github.com/adrijshikhar/binsight/internal/store"
)

func TestPerformanceEvidence(t *testing.T) {
	index := `{"type":"index_done","file_id":1}`
	done := `{"type":"anomalies_done","file_id":1}`
	for _, seq := range [][]string{{index}, {done, index}, {index, `{"type":"anomalies_done","file_id":2}`}} {
		if checkSignals(1, seq) == nil {
			t.Errorf("accepted incomplete scan %v", seq)
		}
	}

	path := filepath.Join(repoRoot(t), "samples/mysql-8.0-full-metadata.binlog")
	srv, st := performanceServer(t, path)
	signals := scanSignals(t, srv)
	f, err := st.GetFileByPath(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := checkSignals(f.ID, signals.messages); err != nil {
		t.Fatal(err)
	}
	page, err := st.QueryEvents(store.EventFilter{FileID: f.ID, Limit: 1})
	if err != nil || page.Total != 43 {
		t.Fatalf("want 43 events, got %+v (%v)", page, err)
	}
	want := performanceFile{
		Name: filepath.Base(path), Bytes: 5364, Events: 43, Transactions: 10, Tables: 1,
		Stats: []store.TableStat{{DBName: "corpus", TableName: "types_all", Inserts: 12, Updates: 5, Deletes: 2, RowsTotal: 19, BytesTotal: 789, TableMapCount: 7}},
		Findings: []performanceFinding{
			{"schema_churn", "low", 234, 0}, {"schema_churn", "low", 463, 0},
			{"schema_churn", "medium", 4984, 0}, {"schema_churn", "high", 5212, 0},
		},
	}
	verifyPerformance(t, st, f, want)
}

func performanceServer(tb testing.TB, dir string) (*Server, *store.Store) {
	tb.Helper()
	state := tb.TempDir()
	st, err := store.Open(filepath.Join(state, "perf.db"))
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() { st.Close() })
	cfg, err := config.Load(st, func(string) string { return "" })
	if err != nil {
		tb.Fatal(err)
	}
	cfg.DataDir, cfg.WatchDir = state, dir
	reg := adapter.NewRegistry()
	reg.Register(gomysql.New())
	for _, role := range []adapter.Role{adapter.RoleIndexer, adapter.RoleDetail} {
		if err := reg.SetRole(role, "go-mysql"); err != nil {
			tb.Fatal(err)
		}
	}
	return New(st, reg, cfg), st
}

type performanceAppend struct {
	Prefix, Committed, Partial, Completed, DDL int64
}

type performanceFinding struct {
	Detector, Severity string
	Position           int64
	TxnStart           int64 `json:"txn_start"`
}

type performanceFile struct {
	Stats                               []store.TableStat `json:"table_stats"`
	Findings                            []performanceFinding
	Name                                string
	Bytes, Events, Transactions, Tables int64
	Append                              performanceAppend
}

func performanceManifest(tb testing.TB, dir string) []performanceFile {
	tb.Helper()
	if !filepath.IsAbs(dir) {
		tb.Fatal("expected absolute logs path")
	}
	data, err := os.ReadFile(filepath.Join(dir, "..", "manifest.json"))
	if err != nil {
		tb.Fatal(err)
	}
	var manifest struct{ Files []performanceFile }
	if err := json.Unmarshal(data, &manifest); err != nil || len(manifest.Files) == 0 {
		tb.Fatalf("invalid or empty manifest: %v", err)
	}
	return manifest.Files
}

type performanceSignals struct {
	start    time.Time
	scan     time.Duration
	messages []string
	elapsed  []time.Duration
}

func scanSignals(tb testing.TB, srv *Server) performanceSignals {
	tb.Helper()
	sub := make(chan string, 64)
	srv.sseMu.Lock()
	srv.sseSubs[sub] = struct{}{}
	srv.sseMu.Unlock()
	var signals performanceSignals
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		for msg := range sub {
			signals.elapsed = append(signals.elapsed, time.Since(signals.start))
			signals.messages = append(signals.messages, msg)
		}
	}()
	signals.start = time.Now()
	err := srv.ScanAndIndex()
	signals.scan = time.Since(signals.start)
	srv.sseMu.Lock()
	delete(srv.sseSubs, sub)
	close(sub)
	srv.sseMu.Unlock()
	select {
	case <-drained:
	case <-time.After(5 * time.Second):
		tb.Fatal("timed out draining scan notifications")
	}
	if err != nil {
		tb.Fatal(err)
	}
	return signals
}

func checkSignals(fileID int64, messages []string) error {
	_, _, err := signalIndices(fileID, messages)
	return err
}

func signalIndices(fileID int64, messages []string) (int, int, error) {
	index := -1
	for i, msg := range messages {
		var signal struct {
			Type   string
			FileID int64 `json:"file_id"`
		}
		if err := json.Unmarshal([]byte(msg), &signal); err != nil {
			return 0, 0, err
		}
		if signal.FileID != fileID {
			continue
		}
		switch signal.Type {
		case "index_done":
			index = i
		case "anomalies_done":
			if index >= 0 {
				return index, i, nil
			}
			return 0, 0, fmt.Errorf("file %d: findings before index", fileID)
		}
	}
	return 0, 0, fmt.Errorf("file %d: missing completion", fileID)
}

// Stream a stable fingerprint for comparisons across builds. Generated IDs
// differ between fresh stores, so identify transactions by start position.
func verifyPerformance(tb testing.TB, st *store.Store, f *store.File, want performanceFile) (int64, string) {
	tb.Helper()
	if f.State != store.FileStateReady || f.IndexedByAdapter != "go-mysql" || f.Size != want.Bytes || f.LastIndexedOffset != want.Bytes {
		tb.Fatalf("incomplete index for %s: %+v", want.Name, f)
	}
	h := sha256.New()
	rows := verifyTables(tb, st, f.ID, want, h)
	verifyFindings(tb, st, f.ID, want, h)
	var txns, committed, txnRows int64
	err := st.DB.QueryRow(`SELECT count(*), sum(status='committed'), sum(rows_inserted+rows_updated+rows_deleted) FROM txns WHERE file_id=?`, f.ID).Scan(&txns, &committed, &txnRows)
	if err != nil || txns != want.Transactions || committed != txns || txnRows != rows {
		tb.Fatalf("%s: committed %d/%d, txn rows %d, want %d transactions, %d rows: %v", want.Name, committed, txns, txnRows, want.Transactions, rows, err)
	}
	events, err := st.DB.Query(`SELECT e.pos,e.end_pos,e.size,e.type_name,e.rows_count,
        coalesce(t.start_pos,0),coalesce(t.end_pos,0),coalesce(t.event_count,0)
        FROM events e LEFT JOIN txns t ON t.id=e.txn_id AND t.file_id=e.file_id
        WHERE e.file_id=? ORDER BY e.pos`, f.ID)
	if err != nil {
		tb.Fatal(err)
	}
	defer events.Close()
	next := int64(adapter.BinlogHeaderEnd)
	var count, eventRows, active, remaining int64
	for events.Next() {
		var pos, end, size, n, start, stop, members int64
		var kind string
		if err := events.Scan(&pos, &end, &size, &kind, &n, &start, &stop, &members); err != nil {
			tb.Fatal(err)
		}
		if pos != next || end != pos+size || size < 19 || kind == "DECODE_ERROR" {
			tb.Fatalf("%s: invalid %s at %d..%d, expected %d", want.Name, kind, pos, end, next)
		}
		if kind == "GTID" || kind == "ANONYMOUS_GTID" {
			if active != 0 {
				tb.Fatalf("overlapping transactions at %d", pos)
			}
			active, remaining = pos, members
		}
		if start != active || (active != 0 && end > stop) || (n != 0 && active == 0) {
			tb.Fatalf("%s: wrong transaction %d at %d, want %d", want.Name, start, pos, active)
		}
		if active != 0 {
			remaining--
			if end == stop {
				if remaining != 0 {
					tb.Fatalf("wrong event count for transaction %d", start)
				}
				active = 0
				txns--
			}
		}
		fmt.Fprintln(h, pos, end, kind, n, start)
		count++
		eventRows += n
		next = end
	}
	if err := events.Err(); err != nil {
		tb.Fatal(err)
	}
	if next != want.Bytes || count != want.Events || eventRows != rows || txns != 0 {
		tb.Fatalf("%s: end %d, events %d, rows %d, unmatched transactions %d", want.Name, next, count, eventRows, txns)
	}
	return rows, fmt.Sprintf("%x", h.Sum(nil))
}

func verifyTables(tb testing.TB, st *store.Store, id int64, want performanceFile, h hash.Hash) int64 {
	stats, err := st.ListTableStats(id)
	if err != nil || int64(len(stats)) != want.Tables || len(stats) != len(want.Stats) || len(stats) == 0 {
		tb.Fatalf("%s: got %d table stats, want %d: %v", want.Name, len(stats), want.Tables, err)
	}
	actual := make(map[store.TableStat]bool, len(stats))
	for _, stat := range stats {
		stat.ID, stat.FileID, stat.ColumnTypesJSON = 0, 0, ""
		actual[*stat] = true
	}
	var rows int64
	for _, expected := range want.Stats {
		matched := actual[expected]
		delete(actual, expected)
		cols, err := st.GetColumns(id, expected.DBName, expected.TableName)
		if !matched || err != nil || len(cols) == 0 {
			tb.Fatalf("%s: expected %+v with full schema, matched=%v columns=%d: %v", want.Name, expected, matched, len(cols), err)
		}
		rows += expected.RowsTotal
		fmt.Fprintln(h, expected, cols)
	}
	return rows
}

func verifyFindings(tb testing.TB, st *store.Store, id int64, want performanceFile, h hash.Hash) {
	remaining := map[performanceFinding]int{}
	for _, f := range want.Findings {
		remaining[f]++
	}
	thresholds := map[string]int64{"huge_txn_bytes": 1 << 30, "huge_txn_rows": 100000, "long_txn": 60, "bulk_row_event": 50000, "pos_wrap": 1 << 32}
	rows, err := st.DB.Query(`SELECT a.detector,a.severity,coalesce(a.event_pos,0),coalesce(t.start_pos,0),a.threshold,a.metric
        FROM anomalies a LEFT JOIN txns t ON t.id=a.txn_id AND t.file_id=a.file_id
        WHERE a.file_id=? ORDER BY 1,2,3,4`, id)
	if err != nil {
		tb.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var got performanceFinding
		var threshold, metric int64
		if err := rows.Scan(&got.Detector, &got.Severity, &got.Position, &got.TxnStart, &threshold, &metric); err != nil {
			tb.Fatal(err)
		}
		if remaining[got] == 0 || threshold != thresholds[got.Detector] {
			tb.Fatalf("%s: unexpected finding %+v at threshold %d", want.Name, got, threshold)
		}
		remaining[got]--
		fmt.Fprintln(h, got, threshold, metric)
	}
	if err := rows.Err(); err != nil {
		tb.Fatal(err)
	}
	for f, n := range remaining {
		if n != 0 {
			tb.Fatalf("%s: missing finding %+v", want.Name, f)
		}
	}
}

func reportScan(b *testing.B, values map[string]any) {
	data, err := json.Marshal(values)
	if err != nil {
		b.Fatal(err)
	}
	fmt.Printf("PERF_SCAN %s\n", data)
}

func BenchmarkPerformanceScan(b *testing.B) {
	dir := os.Getenv("PERF_LOGS")
	if dir == "" {
		b.Skip("set PERF_LOGS to a synthetic logs directory")
	}
	want := performanceManifest(b, dir)
	var srv *Server
	parent := b
	b.Run("Directory", func(b *testing.B) {
		b.StopTimer()
		var size, count int64
		for _, file := range want {
			size += file.Bytes
			count += file.Events
		}
		b.SetBytes(size)
		b.ReportAllocs()
		for i := range b.N {
			// Keep only the final index for the isolated stages.
			owner := b
			if i == b.N-1 {
				owner = parent
			}
			srv, _ = performanceServer(owner, dir)
			before := srv.store.DB.Stats()
			b.StartTimer()
			signals := scanSignals(b, srv)
			b.StopTimer()
			after := srv.store.DB.Stats()
			files, err := srv.store.ListFiles()
			if err != nil || len(files) != len(want) {
				b.Fatalf("got %d files, want %d: %v", len(files), len(want), err)
			}
			for i, f := range files {
				w := want[i]
				if f.Path != filepath.Join(dir, w.Name) {
					b.Fatalf("unexpected file %q, want %q", f.Path, w.Name)
				}
				index, done, err := signalIndices(f.ID, signals.messages)
				if err != nil {
					b.Fatal(err)
				}
				rows, digest := verifyPerformance(b, srv.store, f, w)
				reportScan(b, map[string]any{
					"file": w.Name, "bytes": w.Bytes, "events": w.Events, "transactions": w.Transactions,
					"rows": rows, "findings": len(w.Findings), "index_ns": signals.elapsed[index],
					"anomalies_ns": signals.elapsed[done], "verified_ns": time.Since(signals.start),
					"evidence_sha256": digest,
				})
			}
			verified := time.Since(signals.start)
			db := filepath.Join(srv.cfg.DataDir, "perf.db")
			sizeOf := func(path string) int64 {
				info, err := os.Stat(path)
				if err != nil {
					b.Fatal(err)
				}
				return info.Size()
			}
			runtime.GC()
			var heap runtime.MemStats
			runtime.ReadMemStats(&heap)
			reportScan(b, map[string]any{
				"file": "TOTAL", "bytes": size, "events": count, "scan_ns": signals.scan, "verified_ns": verified,
				"heap_bytes": heap.HeapAlloc, "db_bytes": sizeOf(db), "wal_bytes": sizeOf(db + "-wal"),
				"wait_count": after.WaitCount - before.WaitCount, "wait_ns": after.WaitDuration - before.WaitDuration,
			})
		}
		b.ReportMetric(float64(count)*float64(b.N)/b.Elapsed().Seconds(), "events/s")
	})
	for _, stage := range []string{"Schema", "Detect"} {
		for _, w := range want {
			b.Run(stage+"/"+w.Name, func(b *testing.B) {
				if srv == nil {
					srv, _ = performanceServer(parent, dir)
					if err := srv.ScanAndIndex(); err != nil {
						b.Fatal(err)
					}
				}
				f, err := srv.store.GetFileByPath(filepath.Join(dir, w.Name))
				if err != nil {
					b.Fatal(err)
				}
				b.ReportAllocs()
				b.ResetTimer()
				for range b.N {
					if stage == "Schema" {
						err = srv.buildSchema(f.ID, f.Path)
					} else {
						err = srv.detect(f.ID)
					}
					if err != nil {
						b.Fatal(err)
					}
				}
				b.StopTimer()
				if stage == "Schema" {
					verifyTables(b, srv.store, f.ID, w, sha256.New())
				} else {
					verifyFindings(b, srv.store, f.ID, w, sha256.New())
				}
			})
		}
	}
}

func TestPerformanceCrossing(t *testing.T) {
	path := os.Getenv("PERF_CROSSING")
	if path == "" {
		t.Skip("set PERF_CROSSING to a single binlog over 4 GiB")
	}
	const boundary = 1 << 32
	info, err := os.Stat(path)
	if !filepath.IsAbs(path) || err != nil || !info.Mode().IsRegular() || info.Size() <= boundary {
		t.Fatalf("need an absolute path to one file over 4 GiB: %s (%v)", path, err)
	}
	srv, st := performanceServer(t, path)
	signals := scanSignals(t, srv)
	f, err := st.GetFileByPath(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := checkSignals(f.ID, signals.messages); err != nil {
		t.Fatal(err)
	}
	src, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	indexed, err := st.DB.Query("SELECT pos,end_pos,size FROM events WHERE file_id=? ORDER BY pos", f.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer indexed.Close()
	next := int64(adapter.BinlogHeaderEnd)
	var header [19]byte
	for indexed.Next() {
		if _, err := src.ReadAt(header[:], next); err != nil {
			t.Fatal(err)
		}
		size := int64(binary.LittleEndian.Uint32(header[9:13]))
		var pos, end, storedSize int64
		if err := indexed.Scan(&pos, &end, &storedSize); err != nil {
			t.Fatal(err)
		}
		if pos != next || size < 19 || storedSize != size || end != pos+size || end > info.Size() {
			t.Fatalf("got %d..%d, want %d + %d", pos, end, next, size)
		}
		if pos < boundary+64 && end > boundary-64 {
			off := max(0, boundary-64-pos)
			raw := make([]byte, min(size-off, 128))
			if _, err := src.ReadAt(raw, pos+off); err != nil {
				t.Fatal(err)
			}
			got, err := hexsvc.ReadEvent(path, pos, size, f.ChecksumAlgo, off, int64(len(raw)))
			if err != nil || got.Pos != pos || !bytes.Equal(got.Bytes, raw) || (got.CRCChecked && !got.CRCValid) {
				t.Fatalf("hex mismatch at %d: %v", pos+off, err)
			}
			t.Logf("verified %d..%d at %d", pos, end, pos+off)
		}
		next = end
	}
	if err := indexed.Err(); err != nil || next != info.Size() || next != f.LastIndexedOffset {
		t.Fatalf("walk ended at %d of %d: %v", next, info.Size(), err)
	}
}

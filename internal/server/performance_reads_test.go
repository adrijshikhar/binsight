package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/adrijshikhar/binsight/internal/store"
)

func TestPerformanceOverviewMix(t *testing.T) {
	dir := filepath.Join(repoRoot(t), "samples")
	srv, st := performanceServer(t, dir)
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	f, err := st.GetFileByPath(filepath.Join(dir, "mysql-8.0-full-metadata.binlog"))
	if err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()
	sample := checkOverview(t, h, f.ID, 8, 3, 4, 5, 6)
	if sample.events != 43 || sample.findings != 4 {
		t.Fatalf("overview has %d events and %d findings, want 43 and 4", sample.events, sample.findings)
	}
	if n, err := overviewMix(h, f.ID); err != nil || n != sample.sizes["overview"] {
		t.Fatalf("overview bytes=%d err=%v", n, err)
	}
	broken := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/txns" {
			http.Error(w, "injected", http.StatusInternalServerError)
			return
		}
		h.ServeHTTP(w, r)
	})
	if _, err := overviewMix(broken, f.ID); err == nil {
		t.Fatal("overview ignored a failed transaction request")
	}
}

type readRoute struct{ name, path string }

func overviewRoutes(id int64) []readRoute {
	return []readRoute{
		{"metrics", fmt.Sprintf("/api/files/%d/metrics", id)},
		{"type-counts", fmt.Sprintf("/api/files/%d/type-counts", id)},
		{"transactions", fmt.Sprintf("/api/txns?file=%d", id)},
		{"findings", fmt.Sprintf("/api/anomalies?file=%d", id)},
		{"events", fmt.Sprintf("/api/events?file=%d&limit=500", id)},
	}
}

func readBody(h http.Handler, path string) ([]byte, error) {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://127.0.0.1"+path, nil))
	if w.Code != http.StatusOK || w.Body.Len() == 0 {
		return nil, fmt.Errorf("GET %s: HTTP %d, %d bytes", path, w.Code, w.Body.Len())
	}
	return w.Body.Bytes(), nil
}

func overviewMix(h http.Handler, fileID int64) (int64, error) {
	routes := overviewRoutes(fileID)
	sizes := make([]int64, len(routes))
	errs := make([]error, len(routes))
	var wg sync.WaitGroup
	for i, route := range routes {
		wg.Go(func() {
			body, err := readBody(h, route.path)
			sizes[i], errs[i] = int64(len(body)), err
		})
	}
	wg.Wait()
	var total int64
	for _, n := range sizes {
		total += n
	}
	return total, errors.Join(errs...)
}

type overviewSummary struct {
	events   int64
	findings int
	sizes    map[string]int64
}

// The UI labels transactions by file-wide start order, independent of database IDs.
func checkOverview(tb testing.TB, h http.Handler, id int64, wantLabels ...int) overviewSummary {
	tb.Helper()
	var metrics store.FileMetrics
	var page store.EventPage
	var counts []store.TypeCount
	var txns []store.Txn
	var findings []store.Anomaly
	sizes := make(map[string]int64)
	targets := map[string]any{"metrics": &metrics, "type-counts": &counts, "transactions": &txns, "findings": &findings, "events": &page}
	for _, route := range overviewRoutes(id) {
		body, err := readBody(h, route.path)
		if err != nil {
			tb.Fatal(err)
		}
		if err := json.Unmarshal(body, targets[route.name]); err != nil {
			tb.Fatalf("%s: %v", route.path, err)
		}
		sizes[route.name] = int64(len(body))
		sizes["overview"] += int64(len(body))
	}
	if metrics.Events == 0 || metrics.Events != page.Total || int64(len(page.Events)) != min(500, page.Total) {
		tb.Fatalf("overview metrics=%d total=%d chart=%d", metrics.Events, page.Total, len(page.Events))
	}
	var seriesTotal int64
	for _, bucket := range metrics.Series {
		seriesTotal += bucket.Count
	}
	if seriesTotal != page.Total {
		tb.Fatalf("series counts %d events, want %d", seriesTotal, page.Total)
	}
	byType := make(map[string]int64)
	var total int64
	for _, c := range counts {
		byType[c.TypeName] = c.Count
		total += c.Count
	}
	if total != page.Total || len(byType) != len(metrics.ByType) {
		tb.Fatalf("type counts total=%d want=%d; distinct=%d want=%d", total, page.Total, len(byType), len(metrics.ByType))
	}
	for _, c := range metrics.ByType {
		if byType[c.TypeName] != c.Events {
			tb.Fatalf("%s count=%d want=%d", c.TypeName, byType[c.TypeName], c.Events)
		}
	}
	for _, a := range findings {
		if a.FileID != id {
			tb.Fatalf("finding from file %d, want %d", a.FileID, id)
		}
	}
	labels := make(map[int64]int, len(txns))
	var committed int64
	for i, txn := range txns {
		if txn.FileID != id || txn.ID == 0 || labels[txn.ID] != 0 || (i > 0 && txn.StartPos <= txns[i-1].StartPos) {
			tb.Fatalf("invalid transaction #%d in file %d: %+v", i+1, id, txn)
		}
		labels[txn.ID] = i + 1
		if txn.Status == "committed" {
			committed++
		}
	}
	if committed == 0 || committed != metrics.Txns.Count || len(metrics.LargestTxns) != int(min(5, committed)) {
		tb.Fatalf("committed=%d metrics=%d largest=%d", committed, metrics.Txns.Count, len(metrics.LargestTxns))
	}
	for i, ref := range metrics.LargestTxns {
		label := labels[ref.ID]
		if label == 0 || (wantLabels != nil && (i >= len(wantLabels) || label != wantLabels[i])) {
			tb.Fatalf("largest transaction %d: label #%d; expected labels=%v", i, label, wantLabels)
		}
		txn := txns[label-1]
		if txn.Status != "committed" || txn.GTID != ref.GTID || txn.EventCount != ref.Events || txn.RowsInserted+txn.RowsUpdated+txn.RowsDeleted != ref.Rows {
			tb.Fatalf("transaction #%d disagrees with metrics: %+v vs %+v", label, txn, ref)
		}
	}
	for i, e := range page.Events {
		if e.FileID != id || (i > 0 && e.Pos <= page.Events[i-1].Pos) || (e.TxnID != 0 && labels[e.TxnID] == 0) {
			tb.Fatalf("bad chart event at index %d: %+v", i, e)
		}
	}
	return overviewSummary{page.Total, len(findings), sizes}
}

func BenchmarkPerformanceReads(b *testing.B) {
	dir, file := os.Getenv("PERF_LOGS"), os.Getenv("PERF_FILE")
	if dir == "" {
		b.Skip("set PERF_LOGS and PERF_FILE")
	}
	if !filepath.IsAbs(dir) || filepath.Dir(file) != filepath.Clean(dir) {
		b.Fatal("PERF_FILE must name an absolute file in PERF_LOGS")
	}
	srv, st := performanceServer(b, dir)
	if os.Getenv("PERF_DB") == "" {
		if err := srv.ScanAndIndex(); err != nil {
			b.Fatal(err)
		}
	} else {
		// Reuse the same settled index as BenchmarkPerformanceSQL across all routes.
		root, err := filepath.EvalSymlinks(os.Getenv("PERF_ROOT"))
		if err != nil || !filepath.IsAbs(root) || root == string(filepath.Separator) {
			b.Fatal("set PERF_ROOT to an absolute scratch directory")
		}
		path, err := filepath.EvalSymlinks(os.Getenv("PERF_DB"))
		if err != nil || !filepath.IsAbs(path) || strings.Contains(path, "?") {
			b.Fatal("set PERF_DB to an absolute scratch copy of the closed index")
		}
		rel, err := filepath.Rel(root, path)
		if err != nil || !filepath.IsLocal(rel) {
			b.Fatal("PERF_DB must be inside PERF_ROOT")
		}
		for _, suffix := range []string{"-wal", "-shm"} {
			if _, err := os.Stat(path + suffix); !os.IsNotExist(err) {
				b.Fatalf("expected closed, checkpointed PERF_DB without %s", suffix)
			}
		}
		st, err = store.Open(path)
		if err != nil {
			b.Fatal(err)
		}
		defer st.Close()
		srv.store = st
	}
	f, err := st.GetFileByPath(file)
	if err != nil {
		b.Fatal(err)
	}
	if f.IndexedByAdapter != "go-mysql" || f.State != store.FileStateReady || f.LastIndexedOffset != f.Size {
		b.Fatalf("expected complete go-mysql index: %+v", f)
	}
	h := srv.Handler()
	sample := checkOverview(b, h, f.ID)
	if sample.findings == 0 {
		b.Fatal("missing expected findings")
	}
	tables := readRoute{"tables", fmt.Sprintf("/api/tables?file=%d", f.ID)}
	body, err := readBody(h, tables.path)
	if err != nil {
		b.Fatal(err)
	}
	var stats []store.TableStat
	if err := json.Unmarshal(body, &stats); err != nil || len(stats) == 0 {
		b.Fatalf("missing table statistics: %v", err)
	}
	for _, table := range stats {
		if table.FileID != f.ID {
			b.Fatalf("table from file %d, want %d", table.FileID, f.ID)
		}
	}
	sample.sizes["tables"] = int64(len(body))
	b.Logf("file=%s events=%d tables=%d", file, sample.events, len(stats))
	run := func(name string, read func() (int64, error)) {
		b.Run(name, func(b *testing.B) {
			check := func(n int64, err error) {
				if err != nil || n != sample.sizes[name] {
					b.Fatalf("%s: %d bytes, want %d: %v", name, n, sample.sizes[name], err)
				}
			}
			check(read())
			before := st.DB.Stats()
			for b.Loop() {
				start := time.Now()
				n, err := read()
				elapsed := time.Since(start)
				b.StopTimer()
				after := st.DB.Stats()
				check(n, err)
				b.Logf("sample action=%s ns=%d waits=%d wait_ns=%d bytes=%d", b.Name(), elapsed.Nanoseconds(), after.WaitCount-before.WaitCount, (after.WaitDuration - before.WaitDuration).Nanoseconds(), n)
				before = after
				b.StartTimer()
			}
		})
	}
	for _, route := range append(overviewRoutes(f.ID), tables) {
		run(route.name, func() (int64, error) {
			body, err := readBody(h, route.path)
			return int64(len(body)), err
		})
	}
	run("overview", func() (int64, error) { return overviewMix(h, f.ID) })
}

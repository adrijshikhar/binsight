package server

import (
	"flag"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/adrijshikhar/binsight/internal/sqlkw"
	"github.com/adrijshikhar/binsight/internal/store"
)

// Three XID ends, a cut inside the BEGIN after 2372, and the end of ALTER.
var bundledAppend = performanceAppend{Prefix: 2130, Committed: 2372, Partial: 2392, Completed: 2783, DDL: 2907}

func TestPerformanceAppendReplay(t *testing.T) {
	path := filepath.Join(repoRoot(t), "internal/testdata/corpus/5.5/mysql-5.5.binlog")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	c := bundledAppend
	for _, tc := range []struct {
		name string
		cuts []int64
		want []int64
	}{
		{"committed", []int64{c.Prefix, c.Committed}, []int64{c.Prefix, c.Committed}},
		{"ddl", []int64{c.Completed, info.Size()}, []int64{c.Completed, info.Size()}},
		{"partial", []int64{c.Prefix, c.Partial, info.Size()}, []int64{c.Prefix, c.Committed, info.Size()}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for i, f := range replayTail(t, path, tc.cuts) {
				if f.LastIndexedOffset != tc.want[i] {
					t.Fatalf("cut %d: boundary %d, want %d", tc.cuts[i], f.LastIndexedOffset, tc.want[i])
				}
			}
		})
	}
}

// Use positions instead of generated row IDs, including transaction references.
func tailEvidence(tb testing.TB, st *store.Store, id int64) [3]string {
	tb.Helper()
	var snapshot [3]string
	for i, query := range []string{
		`SELECT json_group_array(json_array(db_name,table_name,confidence,column_count,
			ordinal,name,data_type,is_pk,nullable) ORDER BY db_name,table_name,ordinal)
			FROM table_schemas s LEFT JOIN columns c ON c.table_schema_id=s.id WHERE file_id=?`,
		`SELECT json_group_array(json_array(a.detector,a.severity,t.start_pos,a.event_pos,
			a.db_name,a.table_name,a.metric,a.threshold,a.message,a.detail_json)
			ORDER BY a.detector,t.start_pos,a.event_pos,a.db_name,a.table_name)
			FROM anomalies a LEFT JOIN txns t ON t.id=a.txn_id WHERE a.file_id=?`,
		`SELECT json_group_array(json_array(db_name,table_name,table_map_count,column_types_json,
			inserts,updates,deletes,rows_total,bytes_total) ORDER BY db_name,table_name)
			FROM tables WHERE file_id=?`,
	} {
		if err := st.DB.QueryRow(query, id).Scan(&snapshot[i]); err != nil {
			tb.Fatal(err)
		}
	}
	if snapshot[0] == "[]" || snapshot[1] == "[]" || snapshot[2] == "[]" {
		tb.Fatal("missing schema, findings or table totals")
	}
	return snapshot
}

func replayTail(tb testing.TB, path string, cuts []int64) []*store.File {
	return runTail(tb, path, cuts, nil)
}

type tailMetrics struct {
	b                  *testing.B
	mix                bool
	cuts               performanceAppend
	waits              int64
	wait, read, events time.Duration
	reads              int
	scans              [2]time.Duration
}

func runTail(tb testing.TB, path string, cuts []int64, metrics *tailMetrics) []*store.File {
	tb.Helper()
	src, err := os.Open(path)
	if err != nil {
		tb.Fatal(err)
	}
	defer src.Close()
	dst, err := os.Create(filepath.Join(tb.TempDir(), "binlog.000001"))
	if err != nil {
		tb.Fatal(err)
	}
	defer dst.Close()
	srv, st := performanceServer(tb, dst.Name())
	var scans []*store.File
	var firstID, size int64
	check := func() *store.File {
		f, err := st.GetFileByPath(dst.Name())
		if err != nil {
			tb.Fatal(err)
		}
		if f.State != store.FileStateReady || f.Size != size {
			tb.Fatalf("cut %d: %+v", size, f)
		}
		first, err := st.GetEventAt(f.ID, 4)
		if err != nil {
			tb.Fatal(err)
		}
		if len(scans) == 0 {
			firstID = first.ID
		} else if f.ID != scans[0].ID || first.ID != firstID || f.IndexRevision != scans[0].IndexRevision {
			if metrics != nil {
				metrics.b.ReportMetric(1, "fallbacks/op")
			}
			tb.Fatalf("full rebuild fallback at %d: prefix ID %d -> %d, revision %d -> %d", size, firstID, first.ID, scans[0].IndexRevision, f.IndexRevision)
		}
		return f
	}
	for i, cut := range cuts {
		if cut <= size {
			tb.Fatalf("invalid append cuts %v", cuts)
		}
		if _, err := io.CopyN(dst, src, cut-size); err != nil {
			tb.Fatal(err)
		}
		size = cut
		var signals performanceSignals
		if i == 0 || metrics == nil {
			signals = scanSignals(tb, srv)
		} else {
			signals = metrics.scan(srv, scans[0].ID, i-1)
		}
		f := check()
		if err := checkSignals(f.ID, signals.messages); err != nil {
			tb.Fatal(err)
		}
		if metrics != nil {
			metrics.checkCut(st, f)
		}
		scans = append(scans, f)
	}
	last := scans[len(scans)-1]
	want := tailEvidence(tb, st, last.ID)
	if metrics == nil {
		full, baseline := performanceServer(tb, dst.Name())
		signals := scanSignals(tb, full)
		f, err := baseline.GetFileByPath(dst.Name())
		if err != nil {
			tb.Fatal(err)
		}
		if err := checkSignals(f.ID, signals.messages); err != nil {
			tb.Fatal(err)
		}
		if f.LastIndexedOffset != size || tailEvidence(tb, baseline, f.ID) != want {
			tb.Fatalf("append evidence differs from full scan at %d", size)
		}
	}
	if err := srv.ScanAndIndex(); err != nil {
		tb.Fatal(err)
	}
	retry := check()
	if retry.LastIndexedOffset != size || tailEvidence(tb, st, retry.ID) != want {
		tb.Fatalf("unchanged retry changed evidence at %d", size)
	}
	if metrics != nil {
		checkOverview(tb, srv.Handler(), last.ID)
	}
	return scans
}

func (m *tailMetrics) checkCut(st *store.Store, f *store.File) {
	want := f.Size
	if want == m.cuts.Partial {
		want = m.cuts.Committed
	}
	tail, err := st.QueryEvents(store.EventFilter{FileID: f.ID, Tail: 1})
	if err != nil || len(tail.Events) != 1 {
		m.b.Fatalf("missing tail event: %v", err)
	}
	e := tail.Events[0]
	valid := e.TypeName == "XID"
	if want == m.cuts.DDL {
		valid = e.TypeName == "QUERY" && sqlkw.IsDDL(e.Summary)
	}
	if !valid || f.LastIndexedOffset != want || e.EndPos != want {
		m.b.Fatalf("cut %d: boundary %d and tail %s ending at %d, want %d", f.Size, f.LastIndexedOffset, e.TypeName, e.EndPos, want)
	}
}

func (m *tailMetrics) scan(srv *Server, id int64, stage int) performanceSignals {
	b := m.b
	h := srv.Handler()
	before := srv.store.DB.Stats()
	var readStart, readEnd, eventStart, eventEnd time.Time
	var readErr error
	done := make(chan struct{})
	b.StartTimer()
	if m.mix {
		go func() {
			defer close(done)
			readStart = time.Now()
			_, readErr = overviewMix(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/api/events" {
					eventStart = time.Now()
					defer func() { eventEnd = time.Now() }()
				}
				h.ServeHTTP(w, r)
			}), id)
			readEnd = time.Now()
		}()
	}
	signals := scanSignals(b, srv)
	b.StopTimer()
	m.scans[stage] += signals.scan
	if m.mix {
		<-done
		if readErr != nil {
			b.Fatal(readErr)
		}
		if !eventStart.Before(signals.start.Add(signals.scan)) || !eventEnd.After(signals.start) {
			b.Fatal("foreground /api/events request missed append")
		}
		m.events += eventEnd.Sub(eventStart)
		m.read += readEnd.Sub(readStart)
		m.reads++
	}
	after := srv.store.DB.Stats()
	m.waits += after.WaitCount - before.WaitCount
	m.wait += after.WaitDuration - before.WaitDuration
	return signals
}

func appendCuts(b *testing.B, path string) performanceAppend {
	if path == "" {
		b.Skip("set PERF_FILE to the designated append segment")
	}
	if !filepath.IsAbs(path) {
		b.Fatal("PERF_FILE must be absolute")
	}
	bundled, err := filepath.Abs("../testdata/corpus/5.5/mysql-5.5.binlog")
	if err != nil {
		b.Fatal(err)
	}
	if path == bundled {
		return bundledAppend
	}
	for _, f := range performanceManifest(b, filepath.Dir(path)) {
		if f.Name != filepath.Base(path) {
			continue
		}
		c := f.Append
		if !(4 < c.Prefix && c.Prefix < c.Committed && c.Committed < c.Partial && c.Partial < c.Completed && c.Completed < c.DDL && c.DDL <= f.Bytes) {
			b.Fatalf("invalid append cuts %+v for %s", c, path)
		}
		return c
	}
	b.Fatalf("%s not in manifest", path)
	return performanceAppend{}
}

func BenchmarkPerformanceAppend(b *testing.B) {
	path := os.Getenv("PERF_FILE")
	c := appendCuts(b, path)
	// Each subbenchmark retains its prefix and index until cleanup.
	if flag.Lookup("test.benchtime").Value.String() != "1x" {
		b.Fatal("append replay requires -benchtime=1x")
	}
	for _, tc := range []struct {
		name string
		cuts []int64
	}{
		{"committed", []int64{c.Prefix, c.Committed}},
		{"ddl", []int64{c.Completed, c.DDL}},
		{"partial", []int64{c.Prefix, c.Partial, c.Completed}},
	} {
		for _, mode := range []string{"idle", "overview"} {
			b.Run(tc.name+"/"+mode, func(b *testing.B) {
				b.StopTimer()
				b.ResetTimer()
				m := tailMetrics{b: b, mix: mode == "overview", cuts: c}
				runTail(b, path, tc.cuts, &m)
				b.ReportMetric(0, "fallbacks/op")
				b.ReportMetric(float64(m.waits), "db-waits/op")
				b.ReportMetric(float64(m.wait), "db-wait-ns/op")
				if m.reads > 0 {
					b.ReportMetric(float64(m.read)/float64(m.reads), "ns/overview")
					b.ReportMetric(float64(m.events)/float64(m.reads), "ns/events")
				}
				if len(tc.cuts) == 3 {
					b.ReportMetric(float64(m.scans[0]), "partial-ns/op")
					b.ReportMetric(float64(m.scans[1]), "completion-ns/op")
				}
			})
		}
	}
}

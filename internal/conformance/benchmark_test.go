package conformance

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/adapter/gomysql"
	"github.com/adrijshikhar/binsight/internal/indexer"
	"github.com/adrijshikhar/binsight/internal/store"
)

func performancePath(b *testing.B) string {
	b.Helper()
	path := os.Getenv("PERF_FILE")
	if path == "" {
		b.Skip("set PERF_FILE to a synthetic binlog")
	}
	if !filepath.IsAbs(path) {
		b.Fatal("PERF_FILE must be absolute")
	}
	return path
}

func BenchmarkPerformanceDecode(b *testing.B) { benchDecodePath(b, performancePath(b)) }
func BenchmarkPerformanceIndex(b *testing.B)  { benchIndexPath(b, performancePath(b)) }

func benchDecodePath(b *testing.B, path string) {
	b.Helper()
	absPath := path
	if !filepath.IsAbs(path) {
		absPath = filepath.Join(corpusRoot, path)
	}
	fi, err := os.Stat(absPath)
	if err != nil {
		b.Fatalf("fixture not found: %s", absPath)
	}

	b.SetBytes(fi.Size())
	dec := gomysql.New()
	b.ResetTimer()
	b.ReportAllocs()

	var count int64
	for i := 0; i < b.N; i++ {
		st, err := dec.Decode(context.Background(), adapter.Source{Path: absPath}, adapter.DecodeOpts{})
		if err != nil {
			b.Fatalf("decode: %v", err)
		}
		count = 0
		for {
			_, err := st.Next()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				b.Fatalf("next: %v", err)
			}
			count++
		}
		st.Close()
	}
	b.StopTimer()
	if count == 0 {
		b.Fatal("no events decoded")
	}
	b.ReportMetric(float64(count), "events/op")
	b.ReportMetric(float64(count*int64(b.N))/b.Elapsed().Seconds(), "events/s")
}

func BenchmarkDecode_GoMySQL_8_0(b *testing.B) {
	benchDecodePath(b, "8.0/mysql-8.0.binlog")
}

func BenchmarkDecode_GoMySQL_5_5(b *testing.B) {
	benchDecodePath(b, "5.5/mysql-5.5.binlog")
}

func BenchmarkDecode_GoMySQL_8_0_Full(b *testing.B) {
	benchDecodePath(b, "8.0-full/mysql-8.0-full.binlog")
}

func BenchmarkDecode_GoMySQL_MariaDB_10_6(b *testing.B) {
	benchDecodePath(b, "maria-10.6/mysql-maria-10.6.binlog")
}

func BenchmarkIndex_Pipeline_8_0(b *testing.B) {
	benchIndexPath(b, filepath.Join(corpusRoot, "8.0/mysql-8.0.binlog"))
}

func benchIndexPath(b *testing.B, absPath string) {
	b.Helper()
	fi, err := os.Stat(absPath)
	if err != nil {
		b.Fatalf("fixture not found: %s", absPath)
	}

	b.SetBytes(fi.Size())
	b.ReportAllocs()
	b.ResetTimer()

	for i := 0; i < b.N; i++ {
		b.StopTimer()
		dir := b.TempDir()
		st, err := store.Open(filepath.Join(dir, "bench.db"))
		if err != nil {
			b.Fatal(err)
		}
		fileRec := &store.File{
			Path:    absPath,
			MagicOK: true,
			Size:    fi.Size(),
			State:   store.FileStateIndexing,
		}
		if err := st.UpsertFile(fileRec); err != nil {
			b.Fatal(err)
		}
		saved, err := st.GetFileByPath(absPath)
		if err != nil {
			b.Fatal(err)
		}
		fileRec.ID = saved.ID

		ix := indexer.New(st, gomysql.New())
		b.StartTimer()

		if err := ix.IndexFile(context.Background(), fileRec, nil); err != nil {
			b.Fatalf("IndexFile: %v", err)
		}

		b.StopTimer()
		if fileRec.State != store.FileStateReady || fileRec.LastIndexedOffset != fi.Size() {
			b.Fatalf("incomplete index: %s at %d/%d", fileRec.State, fileRec.LastIndexedOffset, fi.Size())
		}
		page, err := st.QueryEvents(store.EventFilter{FileID: saved.ID, Limit: 1})
		if err != nil || page.Total == 0 {
			b.Fatalf("empty index: %v", err)
		}
		b.ReportMetric(float64(page.Total), "events/op")
		b.ReportMetric(float64(page.Total)*float64(i+1)/b.Elapsed().Seconds(), "events/s")
		st.Close()
	}
}

func BenchmarkStore_QueryEvents(b *testing.B) {
	absPath := filepath.Join(corpusRoot, "8.0/mysql-8.0.binlog")
	fi, err := os.Stat(absPath)
	if err != nil {
		b.Fatalf("fixture not found: %s", absPath)
	}

	dir := b.TempDir()
	st, err := store.Open(filepath.Join(dir, "query_bench.db"))
	if err != nil {
		b.Fatal(err)
	}
	defer st.Close()

	fileRec := &store.File{
		Path:    absPath,
		MagicOK: true,
		Size:    fi.Size(),
		State:   store.FileStateIndexing,
	}
	if err := st.UpsertFile(fileRec); err != nil {
		b.Fatal(err)
	}
	saved, err := st.GetFileByPath(absPath)
	if err != nil {
		b.Fatal(err)
	}
	fileRec.ID = saved.ID

	ix := indexer.New(st, gomysql.New())
	if err := ix.IndexFile(context.Background(), fileRec, nil); err != nil {
		b.Fatalf("IndexFile setup: %v", err)
	}

	b.ReportAllocs()
	b.ResetTimer()

	for i := 0; i < b.N; i++ {
		page, err := st.QueryEvents(store.EventFilter{
			FileID: saved.ID,
			Limit:  50,
		})
		if err != nil {
			b.Fatalf("QueryEvents: %v", err)
		}
		if len(page.Events) == 0 {
			b.Fatal("expected events, got 0")
		}
	}
}

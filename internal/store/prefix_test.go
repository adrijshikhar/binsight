package store

import (
	"os"
	"path/filepath"
	"testing"
)

// Exercise the hashing cost separately from the binlog decoder and SQLite.
func BenchmarkSourceVerification(b *testing.B) {
	const size = 16 << 20
	f := &File{ID: 1, Path: filepath.Join(b.TempDir(), "log"), Size: size, LastIndexedOffset: size}
	if err := os.WriteFile(f.Path, make([]byte, size), 0600); err != nil {
		b.Fatal(err)
	}
	source, err := f.InspectSource(false)
	if err != nil {
		b.Fatal(err)
	}
	if err := f.CapturePrefix(source); err != nil {
		b.Fatal(err)
	}
	b.Run("rescan", func(b *testing.B) {
		for b.Loop() {
			if err := f.VerifyPrefix(); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("append", func(b *testing.B) {
		previous := *f
		previous.LastIndexedOffset -= 4096
		previous.PrefixSHA256 = oldDigest(b, f.Path, previous.LastIndexedOffset)
		for b.Loop() {
			source, err := previous.InspectSource(true)
			if err != nil {
				b.Fatal(err)
			}
			if err := f.CapturePrefix(source); err != nil {
				b.Fatal(err)
			}
		}
	})
}

func oldDigest(b *testing.B, path string, n int64) string {
	r, err := os.Open(path)
	if err != nil {
		b.Fatal(err)
	}
	defer r.Close()
	hash, _, err := prefixHashes(r, n, n)
	if err != nil {
		b.Fatal(err)
	}
	return hash
}

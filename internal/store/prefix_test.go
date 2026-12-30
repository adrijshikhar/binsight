package store

import (
	"crypto/sha256"
	"encoding/hex"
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
	hash, _, err := prefixHashes(r, n, n, false)
	if err != nil {
		b.Fatal(err)
	}
	return hash
}

func TestAppendVerificationRejectsChangedRegions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "log")
	write := func(s string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(s), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("old")
	f := File{Path: path, LastIndexedOffset: 3}
	base, err := f.InspectSource(false)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.CapturePrefix(base); err != nil {
		t.Fatal(err)
	}
	for _, modified := range []string{"Oldtail", "oldTail", "oldtaiL"} {
		write("oldtail")
		source, err := f.InspectSource(true)
		if err != nil {
			t.Fatal(err)
		}
		write(modified)
		next := f
		next.LastIndexedOffset = 6
		if err := next.CapturePrefix(source); err != ErrSourceChanged {
			t.Fatalf("accepted %q: %v", modified, err)
		}
	}
}

func TestBlockVerification(t *testing.T) {
	path := filepath.Join(t.TempDir(), "large")
	data := make([]byte, 5*blockSize+17)
	for i := int64(0); i < int64(len(data)); i += blockSize {
		data[i] = byte(i / blockSize)
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	f := File{Path: path, LastIndexedOffset: int64(len(data))}
	src, err := f.InspectSource(false)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.CapturePrefix(src); err != nil {
		t.Fatal(err)
	}
	root := sha256.New()
	for len(data) > 0 {
		n := min(len(data), int(blockSize))
		leaf := sha256.Sum256(data[:n])
		root.Write(leaf[:])
		data = data[n:]
	}
	if f.PrefixSHA256 != blockFormat+hex.EncodeToString(root.Sum(nil)) {
		t.Fatal("blocks not hashed in file order")
	}
	if err := f.VerifyPrefix(); err != nil {
		t.Fatal(err)
	}
	f.PrefixSHA256, err = tailDigest(file, 0, f.LastIndexedOffset)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.VerifyPrefix(); err != nil {
		t.Fatal(err)
	}
	write, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer write.Close()
	if _, err = write.WriteAt([]byte("tail"), f.LastIndexedOffset); err != nil {
		t.Fatal(err)
	}
	appendSource, err := f.InspectSource(true)
	if err != nil {
		t.Fatal(err)
	}
	f.LastIndexedOffset += 4
	if err = f.CapturePrefix(appendSource); err != nil {
		t.Fatal(err)
	}
	if err = f.VerifyPrefix(); err != nil {
		t.Fatal(err)
	}
	if _, err = write.WriteAt([]byte("x"), blockSize-1); err != nil {
		t.Fatal(err)
	}
	if err = f.VerifyPrefix(); err != ErrSourceChanged {
		t.Fatalf("changed block accepted: %v", err)
	}
}

func TestTwoBoundariesAgreeWithIndependentReads(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "prefix")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	end := 5*blockSize + 17
	if err = f.Truncate(end); err != nil {
		t.Fatal(err)
	}
	for _, n := range []int64{0, 123, 4 * blockSize, 4*blockSize + 13, end - 1} {
		want, err := digest(f, 0, n, false)
		if err != nil {
			t.Fatal(err)
		}
		full, err := digest(f, 0, end, false)
		if err != nil {
			t.Fatal(err)
		}
		a, b, err := prefixHashes(f, end, n, false)
		if err != nil || a != full || b != want {
			t.Fatalf("boundary %d: %s %s %v", n, a, b, err)
		}
	}
}

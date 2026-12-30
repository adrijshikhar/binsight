package store

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"strings"
	"sync"
	"syscall"
)

// ErrSourceChanged means the indexed offsets cannot be trusted for this file.
var ErrSourceChanged = errors.New("binlog source changed")

// A path can be replaced atomically or rewritten in place. Check the physical
// file identity as well as the bytes, and never use the timestamp as proof.
func fileIdentity(info os.FileInfo) string {
	stat := info.Sys().(*syscall.Stat_t)
	return fmt.Sprintf("%d:%d", stat.Dev, stat.Ino)
}

// Large prefixes use ordered, fixed-size SHA-256 leaves. The marker
// distinguishes them from existing single-stream checksums on disk.
const blockSize int64 = 1 << 20
const blockFormat = "blocks1:"

func digest(file *os.File, offset, end int64, legacy bool) (string, error) {
	if offset < 0 || end < offset {
		return "", ErrSourceChanged
	}
	size := end - offset
	if legacy || size < 4*blockSize {
		return tailDigest(file, offset, end)
	}
	root := sha256.New()
	// Bound memory even for very large binlogs. Workers use ReadAt and
	// never share cursors. Only the caller writes the root, in file order.
	var leaves [512][sha256.Size]byte
	for offset < end {
		n := min(int64(len(leaves)), 1+(end-offset-1)/blockSize)
		workers := min(n, int64(runtime.GOMAXPROCS(0)), 8)
		var wg sync.WaitGroup
		var failure error
		var once sync.Once
		for w := range workers {
			wg.Go(func() {
				h := sha256.New()
				buf := make([]byte, 64<<10)
				for i := w; i < n; i += workers {
					start := offset + i*blockSize
					length := min(blockSize, end-start)
					h.Reset()
					got, err := io.CopyBuffer(h, io.NewSectionReader(file, start, length), buf)
					if err != nil || got != length {
						if err == nil {
							err = io.ErrUnexpectedEOF
						}
						once.Do(func() { failure = err })
						return
					}
					h.Sum(leaves[i][:0])
				}
			})
		}
		wg.Wait()
		if failure != nil {
			return "", failure
		}
		for _, leaf := range leaves[:n] {
			root.Write(leaf[:])
		}
		offset += min(n*blockSize, end-offset)
	}
	return blockFormat + hex.EncodeToString(root.Sum(nil)), nil
}

// For partial tails and appends, both boundaries must see the same bytes.
// Keep legacy prefixes readable until the next full index.
func prefixHashes(file *os.File, a, b int64, legacy bool) (string, string, error) {
	if a == b {
		sum, err := digest(file, 0, a, legacy)
		return sum, sum, err
	}
	if a > b {
		y, x, err := prefixHashes(file, b, a, legacy)
		return x, y, err
	}
	if a < 0 {
		return "", "", ErrSourceChanged
	}
	r := io.NewSectionReader(file, 0, b)
	root := sha256.New()
	if legacy || b < 4*blockSize {
		if _, err := io.CopyN(root, r, a); err != nil {
			return "", "", err
		}
		first := hex.EncodeToString(root.Sum(nil))
		if _, err := io.CopyN(root, r, b-a); err != nil {
			return "", "", err
		}
		return first, hex.EncodeToString(root.Sum(nil)), nil
	}
	short := sha256.New()
	buf := make([]byte, blockSize)
	for pos := int64(0); pos < b; {
		block := buf[:min(blockSize, b-pos)]
		if _, err := io.ReadFull(r, block); err != nil {
			return "", "", err
		}
		leaf := sha256.Sum256(block)
		root.Write(leaf[:])
		if pos < a {
			part := block[:min(blockSize, a-pos)]
			if a < 4*blockSize {
				short.Write(part)
			} else {
				if len(part) != len(block) {
					leaf = sha256.Sum256(part)
				}
				short.Write(leaf[:])
			}
		}
		pos += int64(len(block))
	}
	first := hex.EncodeToString(short.Sum(nil))
	if a >= 4*blockSize {
		first = blockFormat + first
	}
	return first, blockFormat + hex.EncodeToString(root.Sum(nil)), nil
}

// UnaffectedByWrite excludes replacements and aliases of the changed file.
func (f *File) UnaffectedByWrite(written os.FileInfo) bool {
	if written == nil {
		return false
	}
	info, err := os.Stat(f.Path)
	return err == nil && info.Size() == f.LastIndexedOffset && fileIdentity(info) == f.FileIdentity && !os.SameFile(info, written)
}

// VerifyReader validates an already-open descriptor against the published
// prefix and the current path. A genuine append leaves this prefix intact.
func (f *File) VerifyReader(file *os.File) error {
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if info.Size() < f.LastIndexedOffset || f.FileIdentity != fileIdentity(info) {
		return ErrSourceChanged
	}
	prefix, err := digest(file, 0, f.LastIndexedOffset, !strings.HasPrefix(f.PrefixSHA256, blockFormat))
	if err != nil {
		return err
	}
	current, err := os.Stat(f.Path)
	if err != nil {
		return err
	}
	if !os.SameFile(info, current) || prefix != f.PrefixSHA256 {
		return ErrSourceChanged
	}
	return nil
}

// VerifyPrefix validates the current file before a scan skips it.
func (f *File) VerifyPrefix() error {
	file, err := os.Open(f.Path)
	if err != nil {
		return err
	}
	defer file.Close()
	return f.VerifyReader(file)
}

// IndexSource remembers the bytes present at the beginning of a decode.
// A growing file may have more bytes by the time its index is published.
type IndexSource struct {
	info     os.FileInfo
	digest   string
	offset   int64
	previous string
}

func tailDigest(file *os.File, offset, end int64) (string, error) {
	h := sha256.New()
	if _, err := io.CopyN(h, io.NewSectionReader(file, offset, end-offset), end-offset); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (f *File) InspectSource(appending bool) (*IndexSource, error) {
	file, err := os.Open(f.Path)
	if err != nil {
		// Virtual decoders may supply a stream without a physical file.
		// Such indexes cannot pass VerifyPrefix or serve guarded bytes.
		if errors.Is(err, os.ErrNotExist) && !f.MagicOK && f.Size == 0 && f.FileIdentity == "" {
			return nil, nil
		}
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	var offset int64
	if appending {
		offset = f.LastIndexedOffset
		if f.FileIdentity != fileIdentity(info) || info.Size() < offset {
			return nil, ErrSourceChanged
		}
	}
	// The committed digest is already persisted. Snapshot only the new bytes
	// here, then verify both regions before publishing the staged rows.
	digest, err := digest(file, offset, info.Size(), false)
	if err != nil {
		return nil, err
	}
	return &IndexSource{info: info, digest: digest, offset: offset, previous: f.PrefixSHA256}, nil
}

// CapturePrefix checks that the decode input was not replaced and binds the
// resulting evidence to the exclusive committed boundary (not an open tail).
func (f *File) CapturePrefix(source *IndexSource) error {
	if source == nil {
		return nil
	}
	file, err := os.Open(f.Path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !os.SameFile(source.info, info) || info.Size() < source.info.Size() || info.Size() < f.LastIndexedOffset {
		return ErrSourceChanged
	}
	checkAt := source.info.Size()
	if source.offset > 0 {
		checkAt = source.offset
	}
	legacy := source.offset >= 4*blockSize && !strings.HasPrefix(source.previous, blockFormat)
	existing, prefix, err := prefixHashes(file, checkAt, f.LastIndexedOffset, legacy)
	if err != nil {
		return err
	}
	if source.offset > 0 {
		if existing != source.previous || f.LastIndexedOffset < source.offset {
			return ErrSourceChanged
		}
		existing, err = digest(file, source.offset, source.info.Size(), false)
	}
	if err != nil {
		return err
	}
	current, err := os.Stat(f.Path)
	if err != nil {
		return err
	}
	if !os.SameFile(info, current) || existing != source.digest {
		return ErrSourceChanged
	}
	f.Size = info.Size()
	f.FileIdentity = fileIdentity(info)
	f.PrefixSHA256 = prefix
	return nil
}

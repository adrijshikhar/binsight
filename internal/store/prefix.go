package store

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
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

// prefixHashes computes the two SHA-256 digests in one sequential read
// without moving a caller's file cursor.
func prefixHashes(file *os.File, a, b int64) (string, string, error) {
	if a > b {
		y, x, err := prefixHashes(file, b, a)
		return x, y, err
	}
	if a < 0 {
		return "", "", ErrSourceChanged
	}
	r := io.NewSectionReader(file, 0, b)
	h := sha256.New()
	if _, err := io.CopyN(h, r, a); err != nil {
		return "", "", err
	}
	x := hex.EncodeToString(h.Sum(nil))
	if a == b {
		return x, x, nil
	}
	if _, err := io.CopyN(h, r, b-a); err != nil {
		return "", "", err
	}
	return x, hex.EncodeToString(h.Sum(nil)), nil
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
	prefix, _, err := prefixHashes(file, f.LastIndexedOffset, f.LastIndexedOffset)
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
	digest, err := tailDigest(file, offset, info.Size())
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
	existing, prefix, err := prefixHashes(file, checkAt, f.LastIndexedOffset)
	if err != nil {
		return err
	}
	if source.offset > 0 {
		if existing != source.previous || f.LastIndexedOffset < source.offset {
			return ErrSourceChanged
		}
		existing, err = tailDigest(file, source.offset, source.info.Size())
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

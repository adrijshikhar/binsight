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
	info   os.FileInfo
	digest string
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
	prefix, digest, err := prefixHashes(file, offset, info.Size())
	if err != nil {
		return nil, err
	}
	if appending && f.PrefixSHA256 != prefix {
		return nil, ErrSourceChanged
	}
	return &IndexSource{info: info, digest: digest}, nil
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
	existing, prefix, err := prefixHashes(file, source.info.Size(), f.LastIndexedOffset)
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

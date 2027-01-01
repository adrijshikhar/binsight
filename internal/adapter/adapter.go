// Package adapter defines the Decoder interface — the ONLY contract the core
// knows about binlog parsing libraries — plus the registry that assigns
// adapters to roles (indexer/detail/diff/stream).
package adapter

import (
	"context"
	"io"
	"os"

	"github.com/adrijshikhar/binsight/internal/schema"
)

// BinlogHeaderEnd is the offset just past the 4-byte binlog magic — the
// FORMAT_DESCRIPTION event starts here. A resume offset must be strictly
// greater to be meaningful.
const BinlogHeaderEnd = 4

// Capabilities declares what a decoder can do; roles are validated against it.
type Capabilities struct {
	FullScan     bool // can stream a whole file with offsets → eligible as indexer
	SeekDecode   bool // can decode a single event at an offset → eligible for detail view
	ResumeDecode bool // can resume a full decode FROM an offset without re-parsing the prefix (true seek) → eligible for append-indexing
	RemoteStream bool // speaks replication protocol → live mode B (phase 2)
	RowImages    bool // decodes row values (vs structure only)
}

// Source identifies the binlog input a decoder should read.
type Source struct {
	Path string
	// File pins a verified descriptor during guarded single-event reads.
	// The caller owns it and decoders must not reopen Path when it is set.
	File *os.File
	// Offset, when >4, asks the decoder to resume decoding AT this byte offset,
	// which MUST be an event boundary where no transaction is open (a committed
	// boundary) — callers gate on Capabilities.ResumeDecode. 0 = from start.
	Offset uint64
}

// CommandFile passes a pinned input as the first ExtraFiles descriptor to
// external adapters. Each decoder starts at byte zero, including on systems
// where opening /dev/fd duplicates the shared file position.
func (s Source) CommandFile() (string, []*os.File, error) {
	if s.File == nil {
		return s.Path, nil, nil
	}
	if _, err := s.File.Seek(0, io.SeekStart); err != nil {
		return "", nil, err
	}
	return "/dev/fd/3", []*os.File{s.File}, nil
}

// DecodeOpts bounds a decode run (event count limit or single-event lookup).
type DecodeOpts struct {
	CountsOnly bool   // Index scans need row counts without materializing normalized cell values.
	Limit      int    // max events to emit; 0 = unlimited
	AtPos      uint64 // if non-zero, emit only the event whose Header.Pos == AtPos
}

// EventStream yields normalized events; Next returns io.EOF when exhausted.
type EventStream interface {
	Next() (*schema.Event, error)
	Close() error
}

// Decoder is implemented by every binlog parser adapter (builtin or exec).
type Decoder interface {
	Name() string
	Capabilities() Capabilities
	// Supports reports whether this decoder can correctly handle a binlog
	// produced by the given server_version (from FORMAT_DESCRIPTION). The
	// registry resolver uses it to route per-file. Builtin adapters declare a
	// broad range until the conformance matrix proves a narrower one.
	Supports(serverVersion string) bool
	Decode(ctx context.Context, src Source, opts DecodeOpts) (EventStream, error)
}

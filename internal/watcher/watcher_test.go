package watcher

import (
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/fsnotify/fsnotify"
)

// A burst of writes within the debounce window collapses to exactly one onChange.
func TestWatcherDebouncesBurst(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		events := make(chan fsnotify.Event)
		paths := make(chan string, 5)
		w := &Watcher{
			fsw:      &fsnotify.Watcher{Events: events},
			debounce: 80 * time.Millisecond,
			onChange: func(path string) { paths <- path },
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		w.Start(ctx)
		for i := 0; i < 5; i++ {
			events <- fsnotify.Event{Name: "binlog.000001", Op: fsnotify.Write}
			time.Sleep(20 * time.Millisecond)
		}
		synctest.Wait()
		if len(paths) != 0 {
			t.Fatal("fired during burst")
		}
		time.Sleep(250 * time.Millisecond)
		synctest.Wait()
		if len(paths) != 1 || <-paths != "binlog.000001" {
			t.Fatal("expected one callback for binlog.000001")
		}
	})
}

func TestWatcherReportsFileWrite(t *testing.T) {
	dir := t.TempDir()
	changed := make(chan struct{}, 1)
	w, err := New(dir, 10*time.Millisecond, func(string) {
		select {
		case changed <- struct{}{}:
		default:
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	w.Start(t.Context())
	if err := os.WriteFile(filepath.Join(dir, "binlog.000001"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	select {
	case <-changed:
	case <-time.After(5 * time.Second):
		t.Fatal("no file notification")
	}
}

// New on a non-existent directory returns an error (caller falls back to no tail).
func TestWatcherNewBadDir(t *testing.T) {
	_, err := New(filepath.Join(t.TempDir(), "does-not-exist"), 10*time.Millisecond, func(string) {})
	if err == nil {
		t.Fatal("expected error adding a non-existent directory")
	}
}

// Close is idempotent: a second call returns nil, not fsnotify's "already closed".
func TestWatcherCloseIdempotent(t *testing.T) {
	dir := t.TempDir()
	w, err := New(dir, 10*time.Millisecond, func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatalf("first Close: %v", err)
	}
	if err := w.Close(); err != nil {
		t.Fatalf("second Close must be a no-op, got %v", err)
	}
}

// Close stops the loop: no onChange fires for events after Close.
func TestWatcherCloseStopsLoop(t *testing.T) {
	dir := t.TempDir()
	var n int32
	w, err := New(dir, 30*time.Millisecond, func(string) { atomic.AddInt32(&n, 1) })
	if err != nil {
		t.Fatal(err)
	}
	w.Start(context.Background())
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(dir, "x"), []byte("y"), 0o644)
	time.Sleep(100 * time.Millisecond)
	if got := atomic.LoadInt32(&n); got != 0 {
		t.Fatalf("no onChange must fire after Close, got %d", got)
	}
}

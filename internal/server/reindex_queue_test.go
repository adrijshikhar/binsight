package server

import (
	"context"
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

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/adapter/gomysql"
	"github.com/adrijshikhar/binsight/internal/store"
)

func queuedFixtures(t *testing.T, count int) (*Server, []*store.File) {
	t.Helper()
	srv := newScanServer(t)
	srv.reg.Register(gomysql.New())
	if err := srv.reg.SetRole(adapter.RoleIndexer, "go-mysql"); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(repoRoot(t), "samples", "mysql-8.0-full-metadata.binlog"))
	if err != nil {
		t.Fatal(err)
	}
	paths := make([]string, count)
	for i := range paths {
		paths[i] = filepath.Join(srv.cfg.WatchDir, fmt.Sprintf("binlog.%06d", i+1))
		if err := os.WriteFile(paths[i], data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	files := make([]*store.File, count)
	for i, path := range paths {
		files[i], err = srv.store.GetFileByPath(path)
		if err != nil {
			t.Fatal(err)
		}
	}
	return srv, files
}

func postReindex(srv *Server, id int64) int {
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1/api/files/%d/reindex", id), nil))
	return rec.Code
}

func eventID(t *testing.T, srv *Server, id int64) int64 {
	t.Helper()
	page, err := srv.store.QueryEvents(store.EventFilter{FileID: id, Limit: 1})
	if err != nil || len(page.Events) != 1 {
		t.Fatalf("events: %v", err)
	}
	return page.Events[0].ID
}

func TestQueuedReindexDiscoveryFailureAndRetry(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	events := make(chan string, 100)
	srv.sseMu.Lock()
	srv.sseSubs[events] = struct{}{}
	srv.sseMu.Unlock()
	defer func() { srv.sseMu.Lock(); delete(srv.sseSubs, events); srv.sseMu.Unlock() }()
	first := eventID(t, srv, files[0].ID)
	index := filepath.Join(srv.cfg.WatchDir, "binlog.index")
	if err := os.WriteFile(index, []byte(strings.Repeat("x", 70000)), 0600); err != nil {
		t.Fatal(err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("POST: %d", got)
	}
	waitPendingClear(t, srv)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/files", nil))
	var listed []*store.File
	if err := json.Unmarshal(rec.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0].State != store.FileStateError || listed[0].Error == "" {
		t.Fatalf("failure not visible: %s", rec.Body.String())
	}
	if got := eventID(t, srv, files[0].ID); got != first {
		t.Fatal("discovery failure changed existing index")
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("failed retry POST: %d", got)
	}
	waitPendingClear(t, srv)
	queued, failures := 0, 0
	for len(events) > 0 {
		var event struct {
			Type   string `json:"type"`
			FileID int64  `json:"file_id"`
		}
		if err := json.Unmarshal([]byte(<-events), &event); err != nil {
			t.Fatal(err)
		}
		if event.FileID == files[0].ID && event.Type == "index_queued" {
			queued++
		}
		if event.FileID == files[0].ID && event.Type == "index_error" {
			failures++
		}
	}
	if queued != 2 || failures != 2 {
		t.Fatalf("retry notifications: queued=%d failures=%d", queued, failures)
	}
	if err := os.Remove(index); err != nil {
		t.Fatal(err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("retry POST: %d", got)
	}
	waitPendingClear(t, srv)
	file, err := srv.store.GetFile(files[0].ID)
	if err != nil || file.State != store.FileStateReady || file.LastIndexedOffset != file.Size {
		t.Fatalf("retry: %+v %v", file, err)
	}
	if file.IndexedAt == files[0].IndexedAt {
		t.Fatal("successful rebuild did not advance indexed_at")
	}
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/files", nil))
	if err := json.Unmarshal(rec.Body.Bytes(), &listed); err != nil || len(listed) != 1 || listed[0].State != store.FileStateReady || listed[0].Error != "" {
		t.Fatalf("retry did not clear failure: %s", rec.Body.String())
	}
	if got := eventID(t, srv, files[0].ID); got == first {
		t.Fatal("retry did not rebuild")
	}
}

func TestFailedReindexDoesNotMaskStaleOrAutomaticRecovery(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	file := files[0]
	if err := srv.store.EnqueueReindex(context.Background(), file.ID, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.FailReindex(file.ID, "", "previous failure"); err != nil {
		t.Fatal(err)
	}
	file.State = store.FileStateStale
	if err := srv.store.UpsertFile(file); err != nil {
		t.Fatal(err)
	}
	readState := func() *store.File {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/files", nil))
		var listed []*store.File
		if err := json.Unmarshal(rec.Body.Bytes(), &listed); err != nil || len(listed) != 1 {
			t.Fatalf("files: %s", rec.Body.String())
		}
		return listed[0]
	}
	if got := readState(); got.State != store.FileStateStale {
		t.Fatalf("failure hid stale state: %+v", got)
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	if got := readState(); got.State != store.FileStateReady || got.Error != "" {
		t.Fatalf("automatic recovery hidden: %+v", got)
	}
}

func TestQueuedReindexSurvivesStoreRestart(t *testing.T) {
	srv, files := queuedFixtures(t, 2)
	first := eventID(t, srv, files[0].ID)
	other := eventID(t, srv, files[1].ID)
	if err := srv.store.EnqueueReindex(context.Background(), files[0].ID, ""); err != nil {
		t.Fatal(err)
	}
	var seq int
	var name, path string
	if err := srv.store.DB.QueryRow(`PRAGMA database_list`).Scan(&seq, &name, &path); err != nil {
		t.Fatal(err)
	}
	if err := srv.store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	restarted := New(reopened, srv.reg, srv.cfg)
	if err := restarted.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	if eventID(t, restarted, files[0].ID) == first {
		t.Fatal("pending request was not recovered")
	}
	if eventID(t, restarted, files[1].ID) != other {
		t.Fatal("restart rebuilt unrelated file")
	}
	requests, err := reopened.ReindexRequests()
	if err != nil || len(requests) != 0 {
		t.Fatalf("request not completed: %v %v", requests, err)
	}
}

func TestCanceledReindexDoesNotQueue(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	request := httptest.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1/api/files/%d/reindex", files[0].ID), nil).WithContext(ctx)
	srv.Handler().ServeHTTP(httptest.NewRecorder(), request)
	requests, err := srv.store.ReindexRequests()
	if err != nil || len(requests) != 0 || srv.scanPending.Load() {
		t.Fatalf("canceled request queued: %v %v", requests, err)
	}
}

type blockedResumeDecoder struct {
	adapter.Decoder
	blocked, release chan struct{}
	once             sync.Once
}

func (d *blockedResumeDecoder) Name() string { return "go-mysql" }
func (d *blockedResumeDecoder) Decode(ctx context.Context, src adapter.Source, opts adapter.DecodeOpts) (adapter.EventStream, error) {
	if src.Offset > 0 {
		d.once.Do(func() { close(d.blocked); <-d.release })
	}
	return d.Decoder.Decode(ctx, src, opts)
}

func TestQueuedReindexDuringOrdinaryAppend(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	data, err := os.ReadFile(files[0].Path)
	if err != nil {
		t.Fatal(err)
	}
	page, err := srv.store.QueryEvents(store.EventFilter{FileID: files[0].ID, Limit: 1})
	if err != nil || len(page.Events) != 1 {
		t.Fatalf("events: %v", err)
	}
	cut := page.Events[0].EndPos
	if err := os.WriteFile(files[0].Path, data[:cut], 0600); err != nil {
		t.Fatal(err)
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	oldID := eventID(t, srv, files[0].ID)
	if err := os.WriteFile(files[0].Path, data, 0600); err != nil {
		t.Fatal(err)
	}
	dec := &blockedResumeDecoder{Decoder: gomysql.New(), blocked: make(chan struct{}), release: make(chan struct{})}
	srv.reg.Register(dec)
	events := make(chan string, 100)
	srv.sseMu.Lock()
	srv.sseSubs[events] = struct{}{}
	srv.sseMu.Unlock()
	defer func() { srv.sseMu.Lock(); delete(srv.sseSubs, events); srv.sseMu.Unlock() }()
	done := make(chan error, 1)
	go func() { done <- srv.ScanAndIndex() }()
	select {
	case <-dec.blocked:
	case <-time.After(time.Second):
		t.Fatal("append did not start")
	}
	release := sync.OnceFunc(func() { close(dec.release) })
	defer release()
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("POST: %d", got)
	}
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	waitPendingClear(t, srv)
	starts := 0
	for len(events) > 0 {
		var event struct {
			Type   string `json:"type"`
			FileID int64  `json:"file_id"`
		}
		if err := json.Unmarshal([]byte(<-events), &event); err != nil {
			t.Fatal(err)
		}
		if event.Type == "index_start" && event.FileID == files[0].ID {
			starts++
		}
	}
	if starts != 2 {
		t.Fatalf("got %d starts, want one append and one explicit rebuild", starts)
	}
	if eventID(t, srv, files[0].ID) == oldID {
		t.Fatal("explicit reindex was lost behind append")
	}
}

type blockedReindexDecoder struct {
	adapter.Decoder
	blocked, release chan struct{}
	once             sync.Once
}

func (d *blockedReindexDecoder) Name() string { return "blocked-reindex" }
func (d *blockedReindexDecoder) Decode(ctx context.Context, src adapter.Source, opts adapter.DecodeOpts) (adapter.EventStream, error) {
	d.once.Do(func() { close(d.blocked); <-d.release })
	return d.Decoder.Decode(ctx, src, opts)
}

func TestQueuedReindexOverlappingRequests(t *testing.T) {
	srv, files := queuedFixtures(t, 3)
	ids := []int64{eventID(t, srv, files[0].ID), eventID(t, srv, files[1].ID), eventID(t, srv, files[2].ID)}
	dec := &blockedReindexDecoder{Decoder: gomysql.New(), blocked: make(chan struct{}), release: make(chan struct{})}
	srv.reg.Register(dec)
	if err := srv.reg.SetRole(adapter.RoleIndexer, dec.Name()); err != nil {
		t.Fatal(err)
	}
	events := make(chan string, 100)
	srv.sseMu.Lock()
	srv.sseSubs[events] = struct{}{}
	srv.sseMu.Unlock()
	defer func() { srv.sseMu.Lock(); delete(srv.sseSubs, events); srv.sseMu.Unlock() }()
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("first POST: %d", got)
	}
	select {
	case <-dec.blocked:
	case <-time.After(time.Second):
		t.Fatal("decoder did not start")
	}
	release := sync.OnceFunc(func() { close(dec.release) })
	defer release()
	results := make(chan int, 2)
	go func() { results <- postReindex(srv, files[0].ID) }()
	go func() { results <- postReindex(srv, files[1].ID) }()
	for i := 0; i < 2; i++ {
		select {
		case got := <-results:
			if got != http.StatusAccepted {
				t.Fatalf("overlap POST: %d", got)
			}
		case <-time.After(time.Second):
			t.Fatal("POST blocked on active decoder")
		}
	}
	release()
	waitPendingClear(t, srv)
	for i := 0; i < 2; i++ {
		if eventID(t, srv, files[i].ID) == ids[i] {
			t.Fatalf("file %d was not rebuilt", i)
		}
	}
	if eventID(t, srv, files[2].ID) != ids[2] {
		t.Fatal("unrelated file rebuilt")
	}
	counts := map[int64]int{}
	drain := func() {
		for len(events) > 0 {
			var event struct {
				Type   string `json:"type"`
				FileID int64  `json:"file_id"`
			}
			if err := json.Unmarshal([]byte(<-events), &event); err != nil {
				t.Fatal(err)
			}
			if event.Type == "index_start" {
				counts[event.FileID]++
			}
		}
	}
	drain()
	if counts[files[0].ID] != 1 || counts[files[1].ID] != 1 || counts[files[2].ID] != 0 {
		t.Fatalf("overlapping rebuild counts: %v", counts)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("subsequent POST: %d", got)
	}
	waitPendingClear(t, srv)
	drain()
	if counts[files[0].ID] != 2 {
		t.Fatalf("intentional later rebuild missing: %v", counts)
	}
}

func TestReindexRejectsDifferentDecoderUntilActiveCompletes(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	first := &blockedReindexDecoder{Decoder: gomysql.New(), blocked: make(chan struct{}), release: make(chan struct{})}
	second := alternateIndexer{gomysql.New()}
	srv.reg.Register(first)
	srv.reg.Register(second)
	if err := srv.reg.SetRole(adapter.RoleIndexer, first.Name()); err != nil {
		t.Fatal(err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("first POST: %d", got)
	}
	select {
	case <-first.blocked:
	case <-time.After(time.Second):
		t.Fatal("first decoder did not start")
	}
	release := sync.OnceFunc(func() { close(first.release) })
	defer release()
	if err := srv.reg.SetRole(adapter.RoleIndexer, second.Name()); err != nil {
		t.Fatal(err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusConflict {
		t.Fatalf("different decoder POST = %d, want conflict", got)
	}
	release()
	waitPendingClear(t, srv)
	file, err := srv.store.GetFile(files[0].ID)
	if err != nil || file.IndexedByAdapter != first.Name() {
		t.Fatalf("first rebuild: %+v %v", file, err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("retry POST: %d", got)
	}
	waitPendingClear(t, srv)
	file, err = srv.store.GetFile(files[0].ID)
	if err != nil || file.IndexedByAdapter != second.Name() {
		t.Fatalf("second rebuild: %+v %v", file, err)
	}
}

func TestQueuedReindexKeepsDecoderWhenDefaultChangesBeforeScan(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	first := alternateIndexer{gomysql.New()}
	srv.reg.Register(first)
	if err := srv.reg.SetRole(adapter.RoleIndexer, first.Name()); err != nil {
		t.Fatal(err)
	}
	srv.scanMu.Lock()
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		srv.scanMu.Unlock()
		t.Fatalf("first POST: %d", got)
	}
	if err := srv.reg.SetRole(adapter.RoleIndexer, "go-mysql"); err != nil {
		srv.scanMu.Unlock()
		t.Fatal(err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusConflict {
		srv.scanMu.Unlock()
		t.Fatalf("different decoder POST: %d", got)
	}
	srv.scanMu.Unlock()
	waitPendingClear(t, srv)
	file, err := srv.store.GetFile(files[0].ID)
	if err != nil || file.IndexedByAdapter != first.Name() {
		t.Fatalf("queued decoder changed: %+v %v", file, err)
	}
}

func TestFileIndexRevisionTracksOnlySuccessfulFullRebuilds(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	readRevision := func() int64 {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/files", nil))
		var listed []struct {
			ID       int64 `json:"id"`
			Revision int64 `json:"index_revision"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &listed); err != nil || len(listed) != 1 {
			t.Fatalf("files: %s", rec.Body.String())
		}
		return listed[0].Revision
	}
	initial := readRevision()
	if initial < 1 {
		t.Fatalf("initial revision = %d", initial)
	}
	data, err := os.ReadFile(files[0].Path)
	if err != nil {
		t.Fatal(err)
	}
	page, err := srv.store.QueryEvents(store.EventFilter{FileID: files[0].ID, Limit: 1})
	if err != nil || len(page.Events) != 1 {
		t.Fatalf("events: %v", err)
	}
	if err := os.WriteFile(files[0].Path, data[:page.Events[0].EndPos], 0600); err != nil {
		t.Fatal(err)
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	truncated := readRevision()
	if truncated <= initial {
		t.Fatalf("full rebuild did not advance revision: %d -> %d", initial, truncated)
	}
	if err := os.WriteFile(files[0].Path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	if got := readRevision(); got != truncated {
		t.Fatalf("append changed revision: %d -> %d", truncated, got)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("POST: %d", got)
	}
	waitPendingClear(t, srv)
	full := readRevision()
	if full <= truncated {
		t.Fatalf("explicit rebuild did not advance: %d -> %d", truncated, full)
	}
	index := filepath.Join(srv.cfg.WatchDir, "binlog.index")
	if err := os.WriteFile(index, []byte(strings.Repeat("x", 70000)), 0600); err != nil {
		t.Fatal(err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("failed POST: %d", got)
	}
	waitPendingClear(t, srv)
	if got := readRevision(); got != full {
		t.Fatalf("failed rebuild changed revision: %d -> %d", full, got)
	}
}

type noResumeDecoder struct{ adapter.Decoder }

func (d noResumeDecoder) Name() string { return "no-resume" }
func (d noResumeDecoder) Capabilities() adapter.Capabilities {
	c := d.Decoder.Capabilities()
	c.ResumeDecode = false
	return c
}

type failingReindexDecoder struct{ adapter.Decoder }

func (d failingReindexDecoder) Name() string { return "failing-indexer" }
func (d failingReindexDecoder) Decode(context.Context, adapter.Source, adapter.DecodeOpts) (adapter.EventStream, error) {
	return nil, errors.New("decode failure")
}

func TestIndexRevisionAdvancesWhenGrowthRequiresFullRebuild(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	data, err := os.ReadFile(files[0].Path)
	if err != nil {
		t.Fatal(err)
	}
	page, err := srv.store.QueryEvents(store.EventFilter{FileID: files[0].ID, Limit: 1})
	if err != nil || len(page.Events) != 1 {
		t.Fatalf("events: %v", err)
	}
	if err := os.WriteFile(files[0].Path, data[:page.Events[0].EndPos], 0600); err != nil {
		t.Fatal(err)
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	decoder := noResumeDecoder{gomysql.New()}
	srv.reg.Register(decoder)
	if err := srv.reg.SetRole(adapter.RoleIndexer, decoder.Name()); err != nil {
		t.Fatal(err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("POST: %d", got)
	}
	waitPendingClear(t, srv)
	before, err := srv.store.GetFile(files[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(files[0].Path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	after, err := srv.store.GetFile(files[0].ID)
	if err != nil || after.IndexRevision <= before.IndexRevision {
		t.Fatalf("growth full revision: %+v -> %+v (%v)", before, after, err)
	}
	fail := failingReindexDecoder{gomysql.New()}
	srv.reg.Register(fail)
	if err := srv.reg.SetRole(adapter.RoleIndexer, fail.Name()); err != nil {
		t.Fatal(err)
	}
	if got := postReindex(srv, files[0].ID); got != http.StatusAccepted {
		t.Fatalf("failed POST: %d", got)
	}
	waitPendingClear(t, srv)
	failed, err := srv.store.GetFile(files[0].ID)
	if err != nil || failed.IndexRevision != after.IndexRevision {
		t.Fatalf("failed rebuild changed revision: %+v %v", failed, err)
	}
}

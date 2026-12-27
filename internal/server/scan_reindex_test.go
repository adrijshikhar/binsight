package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/adapter/gomysql"
	"github.com/adrijshikhar/binsight/internal/config"
	"github.com/adrijshikhar/binsight/internal/store"
)

type alternateIndexer struct{ adapter.Decoder }

func (alternateIndexer) Name() string { return "alternate" }

func TestDefaultIndexerChangeRebuildsOnlySelectedFile(t *testing.T) {
	srv := newScanServer(t)
	original := gomysql.New()
	alternate := alternateIndexer{original}
	srv.reg.Register(original)
	srv.reg.Register(alternate)
	if err := srv.reg.SetRole(adapter.RoleIndexer, original.Name()); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(repoRoot(t), "samples", "mysql-8.0-full-metadata.binlog"))
	if err != nil {
		t.Fatal(err)
	}
	selected := filepath.Join(srv.cfg.WatchDir, "binlog.000001")
	unselected := filepath.Join(srv.cfg.WatchDir, "binlog.000002")
	for _, path := range []string{selected, unselected} {
		if err := os.WriteFile(path, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	readFile := func(path string) (*store.File, int64) {
		t.Helper()
		file, err := srv.store.GetFileByPath(path)
		if err != nil {
			t.Fatal(err)
		}
		page, err := srv.store.QueryEvents(store.EventFilter{FileID: file.ID, Limit: 1})
		if err != nil || len(page.Events) != 1 || file.State != store.FileStateReady {
			t.Fatalf("missing ready events for %s: %v", path, err)
		}
		return file, page.Events[0].ID
	}
	target, selectedID := readFile(selected)
	_, unselectedID := readFile(unselected)
	putSettings(t, srv, `{"roles":{"indexer":"alternate"}}`, http.StatusOK)

	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	if _, id := readFile(selected); id != selectedID {
		t.Fatal("a routine scan rebuilt the selected file before the re-index request")
	}
	if _, id := readFile(unselected); id != unselectedID {
		t.Fatal("a routine scan rebuilt the unselected file")
	}

	response := httptest.NewRecorder()
	srv.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1/api/files/%d/reindex", target.ID), nil))
	if response.Code != http.StatusAccepted {
		t.Fatalf("POST reindex = %d: %s", response.Code, response.Body.String())
	}
	waitPendingClear(t, srv)
	if file, id := readFile(selected); id == selectedID || file.IndexedByAdapter != alternate.Name() {
		t.Fatalf("selected file did not rebuild with alternate: %+v", file)
	}

	reloaded, err := config.Load(srv.store, func(key string) string {
		if key == "BINSIGHT_WATCH_DIR" {
			return srv.cfg.WatchDir
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	reg := adapter.NewRegistry()
	reg.Register(original)
	reg.Register(alternate)
	if err := reg.SetRole(adapter.RoleIndexer, reloaded.Roles.Indexer); err != nil {
		t.Fatal(err)
	}
	restarted := New(srv.store, reg, reloaded)
	if err := restarted.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	if file, id := readFile(unselected); id != unselectedID || file.IndexedByAdapter != original.Name() {
		t.Fatalf("unselected file changed after rebuild and restart: %+v, event %d", file, id)
	}
}

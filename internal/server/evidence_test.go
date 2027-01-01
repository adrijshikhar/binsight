package server

import (
	"context"
	"encoding/binary"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/adapter/gomysql"
	"github.com/adrijshikhar/binsight/internal/store"
)

func guardedQuery(s *store.Store, f *store.File, e *store.EventRow) string {
	return fmt.Sprintf("?index_generation=%s&index_revision=%d&event_id=%d", s.IndexGeneration(), f.IndexRevision, e.ID)
}

func checkGuardedRoute(t *testing.T, srv *Server, id, pos int64, suffix, query string, want int) {
	t.Helper()
	r := httptest.NewRequest("GET", fmt.Sprintf("http://127.0.0.1/api/events/%d/%d%s%s", id, pos, suffix, query), nil)
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, r)
	if w.Code != want {
		t.Fatalf("%s: got %d, want %d: %s", r.URL, w.Code, want, w.Body.String())
	}
	if want == http.StatusConflict && (strings.Contains(w.Body.String(), `"bytes"`) || strings.Contains(w.Body.String(), `"header"`) || strings.Contains(w.Body.String(), `"fields"`)) {
		t.Fatalf("returned replacement evidence on conflict: %s", w.Body.String())
	}
}

func TestEvidenceGuardBeforeAndAfterReplacement(t *testing.T) {
	srv, s, path, data, cut := growServer(t)
	if err := srv.reg.SetDiffSet([]string{"go-mysql"}); err != nil {
		t.Fatal(err)
	}
	f, err := s.GetFileByPath(path)
	if err != nil {
		t.Fatal(err)
	}
	ev, err := s.GetEventAt(f.ID, 4)
	if err != nil {
		t.Fatal(err)
	}
	query := guardedQuery(s, f, ev)
	checkAll := func(q string, want int) {
		t.Helper()
		for _, suffix := range []string{"", "/hex", "/diff"} {
			checkGuardedRoute(t, srv, f.ID, 4, suffix, q, want)
		}
	}
	checkAll(query, 200)
	checkAll("?event_id=1", 409)
	checkAll(query+"&event_id=1", 409)
	checkAll(strings.Replace(query, s.IndexGeneration(), "old", 1), 409)
	checkAll(strings.Replace(query, "event_id=", "event_id=42", 1), 409)
	checkGuardedRoute(t, srv, f.ID, 5, "/hex", query, 409)
	checkGuardedRoute(t, srv, f.ID+1, 4, "/hex", query, 409)

	binary.LittleEndian.PutUint32(data[4:8], uint32(ev.TS+1))
	if err := os.WriteFile(path+".next", data[:cut], 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".next", path); err != nil {
		t.Fatal(err)
	}
	checkAll(query, 409)
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	checkAll(query, 409)
	after, err := s.GetFile(f.ID)
	if err != nil || after.IndexRevision != f.IndexRevision+1 {
		t.Fatalf("missing revision change: %+v, %v", after, err)
	}
	current, err := s.GetEventAt(f.ID, 4)
	if err != nil || current.TS != ev.TS+1 {
		t.Fatalf("replacement not indexed: %+v, %v", current, err)
	}
	newQuery := guardedQuery(s, after, current)
	checkAll(newQuery, 200)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := srv.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	checkAll(newQuery, 200) // append preserves the published event
}

type replacingDecoder struct {
	adapter.Decoder
	replace func()
}

func (d replacingDecoder) Name() string { return "replacing" }
func (d replacingDecoder) Decode(ctx context.Context, src adapter.Source, opts adapter.DecodeOpts) (adapter.EventStream, error) {
	d.replace()
	return d.Decoder.Decode(ctx, src, opts)
}

func TestGuardReplacementDuringRead(t *testing.T) {
	for _, suffix := range []string{"", "/diff", "/hex"} {
		t.Run("event"+suffix, func(t *testing.T) {
			srv, s, path, data, cut := growServer(t)
			f, err := s.GetFileByPath(path)
			if err != nil {
				t.Fatal(err)
			}
			ev, err := s.GetEventAt(f.ID, 4)
			if err != nil {
				t.Fatal(err)
			}
			query := guardedQuery(s, f, ev)
			replace := func() {
				data[4] ^= 1
				if err := os.WriteFile(path+".next", data[:cut], 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(path+".next", path); err != nil {
					t.Fatal(err)
				}
			}
			if suffix == "/hex" {
				// Interleave at the exact request boundary shared by the hex
				// handler and its final check without relying on a timing race.
				r := httptest.NewRequest("GET", "/hex"+query, nil)
				r.SetPathValue("file", itoa(f.ID))
				r.SetPathValue("pos", "4")
				read, err := srv.eventCoords(r)
				if err != nil {
					t.Fatal(err)
				}
				defer read.close()
				replace()
				var stamp [4]byte
				if _, err := read.source.File.ReadAt(stamp[:], 4); err != nil || int64(binary.LittleEndian.Uint32(stamp[:])) != ev.TS {
					t.Fatal("descriptor switched to replacement")
				}
				rec := httptest.NewRecorder()
				if srv.stillCurrent(rec, r, read) || rec.Code != 409 {
					t.Fatalf("replacement not rejected: %s", rec.Body.String())
				}
				return
			}
			dec := replacingDecoder{gomysql.New(), replace}
			srv.reg.Register(dec)
			if err := srv.reg.SetRole(adapter.RoleDetail, dec.Name()); err != nil {
				t.Fatal(err)
			}
			if err := srv.reg.SetDiffSet([]string{dec.Name()}); err != nil {
				t.Fatal(err)
			}
			checkGuardedRoute(t, srv, f.ID, 4, suffix, query, 409)
		})
	}
}

func TestScanRestartsInterruptedDetection(t *testing.T) {
	srv, s, path, _, _ := growServer(t)
	f, err := s.GetFileByPath(path)
	if err != nil {
		t.Fatal(err)
	}
	first := eventID(t, srv, f.ID)
	run, err := s.BeginDetection(f.ID, srv.cfg.Anomaly.Key())
	if err != nil {
		t.Fatal(err)
	}
	var seq int
	var name, dbPath string
	if err := s.DB.QueryRow("PRAGMA database_list").Scan(&seq, &name, &dbPath); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := store.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	restarted := New(reopened, srv.reg, srv.cfg)
	if err := restarted.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	status, err := reopened.ReadFindings(t.Context(), f.ID, "")
	if err != nil || status.Status != store.FindingsReady || eventID(t, restarted, f.ID) != first {
		t.Fatalf("restart: %+v, %v", status, err)
	}
	after, err := reopened.GetFile(f.ID)
	if err != nil || after.IndexRevision != f.IndexRevision || after.DashboardVersion <= run.Version {
		t.Fatalf("wrong revision: %+v, %v", after, err)
	}
	if err := restarted.ScanAndIndex(); err != nil {
		t.Fatal(err)
	}
	stable, err := reopened.GetFile(f.ID)
	if err != nil || stable.DashboardVersion != after.DashboardVersion {
		t.Fatalf("unnecessary rerun: %+v, %v", stable, err)
	}
}

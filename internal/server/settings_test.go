package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/adapter/gomysql"
	"github.com/adrijshikhar/binsight/internal/anomaly"
	"github.com/adrijshikhar/binsight/internal/config"
)

func putSettings(t *testing.T, srv *Server, body string, wantStatus int) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "http://127.0.0.1/api/settings", strings.NewReader(body)))
	if rec.Code != wantStatus {
		t.Fatalf("PUT settings = %d, want %d: %s", rec.Code, wantStatus, rec.Body.String())
	}
	return rec
}

func TestPutSettingsFailedSavePreservesConfigAndRoles(t *testing.T) {
	for _, tc := range []struct {
		name   string
		body   string
		status int
	}{
		{"invalid detail", `{"roles":{"indexer":"script","detail":"missing"}}`, http.StatusBadRequest},
		{"invalid diff", `{"roles":{"indexer":"script","detail":"script","diff":["missing"]}}`, http.StatusBadRequest},
		{"invalid stream", `{"roles":{"indexer":"script","detail":"script","diff":["script"]},"stream":{"flavor":"invalid"}}`, http.StatusBadRequest},
		{"persistence failure", `{"roles":{"indexer":"script","detail":"script","diff":["script"]},"page_size":42,"anomaly":{"txn_rows":7},"stream":{"host":"db.example"}}`, http.StatusInternalServerError},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := newScanServer(t)
			srv.reg.Register(gomysql.New())
			for _, role := range []adapter.Role{adapter.RoleIndexer, adapter.RoleDetail} {
				if err := srv.reg.SetRole(role, "go-mysql"); err != nil {
					t.Fatal(err)
				}
			}
			if err := srv.reg.SetDiffSet([]string{"go-mysql"}); err != nil {
				t.Fatal(err)
			}
			original := *srv.cfg
			if err := config.Save(srv.store, &original); err != nil {
				t.Fatal(err)
			}
			persisted, err := srv.store.GetSetting("config")
			if err != nil {
				t.Fatal(err)
			}
			if tc.status == http.StatusInternalServerError {
				if _, err := srv.store.DB.Exec(`CREATE TRIGGER deny_config_update BEFORE UPDATE ON settings
					BEGIN SELECT RAISE(ABORT, 'settings write failed'); END`); err != nil {
					t.Fatal(err)
				}
			}

			putSettings(t, srv, tc.body, tc.status)

			if !reflect.DeepEqual(*srv.cfg, original) {
				t.Error("failed save changed runtime config")
			}
			for _, role := range []adapter.Role{adapter.RoleIndexer, adapter.RoleDetail} {
				if got := srv.reg.ForRole(role).Name(); got != "go-mysql" {
					t.Errorf("failed save changed %s adapter to %q", role, got)
				}
			}
			if got := srv.reg.DiffSet(); len(got) != 1 || got[0].Name() != "go-mysql" {
				t.Error("failed save changed the adapter diff set")
			}
			if got, err := srv.store.GetSetting("config"); err != nil || got != persisted {
				t.Errorf("persisted config changed or could not be read: %v", err)
			}
			if tc.status == http.StatusInternalServerError {
				if _, err := srv.store.DB.Exec(`DROP TRIGGER deny_config_update`); err != nil {
					t.Fatal(err)
				}
				putSettings(t, srv, tc.body, http.StatusOK)
				if got := srv.reg.ForRole(adapter.RoleIndexer).Name(); got != "script" {
					t.Errorf("successful retry left indexer at %q", got)
				}
			}
		})
	}
}

func TestPutSettingsExplicitZeroRestoresThresholdDefault(t *testing.T) {
	srv := newScanServer(t)
	putSettings(t, srv, `{"anomaly":{"txn_bytes":101,"txn_rows":102,"txn_seconds":103,"event_rows":104}}`, http.StatusOK)

	defaults := anomaly.DefaultThresholds()
	for _, tc := range []struct {
		body string
		want anomaly.Thresholds
	}{
		{`{"anomaly":{"txn_bytes":0,"txn_seconds":0}}`, anomaly.Thresholds{
			TxnBytes: defaults.TxnBytes, TxnRows: 102, TxnSeconds: defaults.TxnSeconds, EventRows: 104,
		}},
		{`{"anomaly":{"txn_rows":0,"event_rows":0}}`, defaults},
	} {
		rec := putSettings(t, srv, tc.body, http.StatusOK)
		var response config.Config
		if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if response.Anomaly != tc.want {
			t.Errorf("PUT settings anomaly = %+v, want %+v", response.Anomaly, tc.want)
		}
		srv.cfgMu.RLock()
		current := srv.cfg.Anomaly
		srv.cfgMu.RUnlock()
		if current != tc.want {
			t.Errorf("runtime anomaly = %+v, want %+v", current, tc.want)
		}
		stored, err := config.Load(srv.store, func(string) string { return "" })
		if err != nil {
			t.Fatal(err)
		}
		if stored.Anomaly != tc.want {
			t.Errorf("persisted anomaly = %+v, want %+v", stored.Anomaly, tc.want)
		}
	}
}

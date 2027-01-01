package server

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/adrijshikhar/binsight/internal/store"
)

func TestDashboardSample(t *testing.T) {
	srv, files := queuedFixtures(t, 1)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	var q store.DashboardRequest
	for _, metric := range []string{"events", "throughput", "transactions", "tables", "anomalies"} {
		q.Panels = append(q.Panels, store.DashboardPanelSpec{ID: metric, Metric: metric})
	}
	read := func(want int) store.DashboardResponse {
		t.Helper()
		encoded, err := json.Marshal(q)
		if err != nil {
			t.Fatal(err)
		}
		response, err := ts.Client().Get(ts.URL + "/api/dashboard?request=" + url.QueryEscape(string(encoded)))
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var out store.DashboardResponse
		if err := json.NewDecoder(response.Body).Decode(&out); err != nil || response.StatusCode != want {
			t.Fatalf("HTTP %d, decode %v", response.StatusCode, err)
		}
		return out
	}
	data := read(200)
	if len(data.Panels) != 5 || data.Panels[0].Summary.Total != 43 || data.Panels[1].Summary.Rate != nil || len(data.Panels[2].Transactions) == 0 || len(data.Panels[3].Tables) == 0 {
		t.Fatalf("unexpected dashboard %+v", data)
	}
	ordered := data.Panels[0].Ordered
	if len(ordered) != 43 || ordered[41].Ref.Offset != 5212 || ordered[41].Size != 105 || !strings.Contains(ordered[41].Summary, "TRUNCATE TABLE") {
		t.Fatalf("ordered sample %+v", ordered)
	}
	q.Pin = &data.Range
	q.Snapshot = data.Snapshot
	row := data.Panels[3].Tables[0]
	q.Detail = &store.DashboardDetail{Panel: "tables", Source: row.Source, Database: row.Database, Table: row.Table}
	transactions := read(200).Transactions
	if len(transactions) == 0 {
		t.Fatal("no transactions for table")
	}
	q.Detail = &store.DashboardDetail{Panel: "tables", Source: row.Source, Txn: strconv.FormatInt(transactions[0].Txn, 10)}
	if len(read(200).Members) == 0 {
		t.Fatal("no transaction members")
	}
	q.Detail = nil
	q.Operation = "query"
	ref := read(200).Panels[0].Summary.Ref
	if ref == nil || ref.Offset != 5212 || ref.FileID != files[0].ID {
		t.Fatalf("DDL reference %+v", ref)
	}
	if _, err := srv.store.DB.Exec("UPDATE files SET dashboard_version=dashboard_version+1"); err != nil {
		t.Fatal(err)
	}
	if len(read(409).Panels) > 0 {
		t.Fatal("returned stale panels")
	}
	q.Pin = nil
	read(409)
}

func TestDashboardInvalidQuery(t *testing.T) {
	srv := new(Server)
	for _, raw := range []string{"", "request=null", "request=%xx", "request={}&request={}", "request={}&other=1", "request=" + url.QueryEscape(`{"check":true,"bad":1}`), "request={}{}", "request=" + strings.Repeat("x", dashboardQueryLimit)} {
		w := httptest.NewRecorder()
		srv.handleDashboard(w, httptest.NewRequest("GET", "/api/dashboard?"+raw, nil))
		if w.Code != 400 && w.Code != 414 {
			t.Fatalf("HTTP %d for %.100s", w.Code, raw)
		}
	}
}

func TestSourceSelectionRecovery(t *testing.T) {
	srv := newScanServer(t)
	if _, err := srv.store.DB.Exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<65) INSERT INTO files(path,state) SELECT 'log'||i,'ready' FROM n"); err != nil {
		t.Fatal(err)
	}
	q := store.DashboardRequest{Panels: []store.DashboardPanelSpec{{ID: "a", Metric: "events"}}}
	read := func() *httptest.ResponseRecorder {
		body, _ := json.Marshal(q)
		w := httptest.NewRecorder()
		srv.handleDashboard(w, httptest.NewRequest("GET", "/api/dashboard?request="+url.QueryEscape(string(body)), nil))
		return w
	}
	w := read()
	var result struct {
		Sources []store.DashboardSource
		Limit   int
	}
	if w.Code != 400 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Sources) != 65 || result.Limit != 64 {
		t.Fatal(w.Body.String())
	}
	for _, s := range result.Sources[:result.Limit] {
		q.Sources = append(q.Sources, s.ID)
	}
	if w = read(); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
}

func TestLayoutMethodsAndRelativeBudget(t *testing.T) {
	srv := newScanServer(t)
	srv.cfg.DataDir = t.TempDir()
	h := srv.Handler()
	call := func(method, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(method, "http://127.0.0.1/api/dashboards", strings.NewReader(body)))
		return w
	}
	if w := call("HEAD", ""); w.Code != 200 {
		t.Fatal(w.Code)
	}
	body := `{"name":"Weekly","refresh":"paused","relative_seconds":604800,"panels":[{"id":"a","metric":"events","title":"Events","bucket":60}]}`
	if w := call("PUT", body); w.Code != 400 || !strings.Contains(w.Body.String(), "too many buckets") {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := call("GET", ""); strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatal(w.Body.String())
	}
	if w := call("PUT", strings.Replace(body, "60}", "300}", 1)); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
}

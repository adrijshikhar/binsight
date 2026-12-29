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

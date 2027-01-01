package store

import (
	"errors"
	"testing"
)

func dashboardFixture(t *testing.T, s *Store, query string) {
	t.Helper()
	if _, err := s.DB.Exec(query); err != nil {
		t.Fatal(err)
	}
}

func TestDashboardCommitAndEventTime(t *testing.T) {
	s := newTestStore(t)
	dashboardFixture(t, s, `
 INSERT INTO files(path,state,last_indexed_offset) VALUES('one','ready',484);
 INSERT INTO txns(file_id,start_pos,end_pos,commit_ts,status,rows_updated) VALUES
 (1,4,244,120,'committed',3),(1,244,484,120,'rolled_back',1),(1,484,724,120,'committed',1);
 INSERT INTO events(file_id,pos,end_pos,size,ts,type_code,type_name,server_id,txn_id,db_name,table_name,rows_count) VALUES
 (1,4,84,80,100,2,'QUERY',1,1,NULL,NULL,0),
 (1,84,164,80,110,31,'UPDATE_ROWS_V2',1,1,'shop','orders',3),
 (1,164,244,80,120,16,'XID',1,1,NULL,NULL,0),
 (1,324,404,80,111,31,'UPDATE_ROWS_V2',1,2,'shop','orders',1),
 (1,564,644,80,110,31,'UPDATE_ROWS_V2',1,3,'shop','orders',1);
 INSERT INTO findings_status(file_id,dashboard_version,index_revision,config_revision,status) VALUES(1,1,0,0,'ready');
 INSERT INTO anomalies(file_id,detector,severity,txn_id,event_pos,message) VALUES
 (1,'a','high',1,84,'both'),(1,'b','high',NULL,84,'tied'),(1,'c','high',1,NULL,'commit'),(1,'d','low',NULL,NULL,'untimed');`)
	q := DashboardRequest{Panels: []DashboardPanelSpec{{ID: "e", Metric: "events", Bucket: 5}, {ID: "tx", Metric: "transactions"}, {ID: "t", Metric: "tables"}, {ID: "a", Metric: "anomalies"}}}
	read := func() []DashboardPanel {
		t.Helper()
		got, err := s.ReadDashboard(t.Context(), q)
		if err != nil {
			t.Fatal(err)
		}
		q.Snapshot = got.Snapshot
		return got.Panels
	}
	all := read()
	if all[0].Summary.Total != 4 || all[3].Total != 3 || all[3].Untimed != 1 {
		t.Fatalf("totals %+v", all)
	}
	q.Operation = "update"
	q.Pin = &DashboardInterval{110, 120}
	early := read()
	if early[0].Summary.Update != 2 || early[1].Total != 0 || early[2].Total != 0 || early[3].Total != 2 {
		t.Fatalf("pre-commit %+v", early)
	}
	q.Pin = &DashboardInterval{120, 121}
	late := read()
	if late[0].Summary.Update != 0 || late[1].Total != 1 || late[1].Transactions[0].Bytes != 240 || late[2].Tables[0].Rows != 3 || late[3].Total != 1 {
		t.Fatalf("at commit %+v", late)
	}
	q.Detail = &DashboardDetail{Panel: "tx", Source: late[1].Sources[0], Txn: "1"}
	got, err := s.ReadDashboard(t.Context(), q)
	if err != nil || len(got.Members) != 3 {
		t.Fatalf("members: %+v %v", got, err)
	}
	dashboardFixture(t, s, "INSERT INTO files(path) VALUES('new')")
	if _, err := s.ReadDashboard(t.Context(), q); !errors.Is(err, ErrDashboardStale) {
		t.Fatalf("rotation: %v", err)
	}
}

func TestDashboardSpike(t *testing.T) {
	s := newTestStore(t)
	dashboardFixture(t, s, `
 INSERT INTO files(path,state,last_indexed_offset) VALUES ('shop','ready',20000000),('billing','ready',20000000),('warehouse','ready',20000000);
 INSERT INTO findings_status(file_id,dashboard_version,index_revision,config_revision,status) SELECT id,1,0,0,'ready' FROM files;
 INSERT INTO txns(file_id,start_pos,end_pos,commit_ts,status,rows_inserted) VALUES(1,4,10000000,73939,'committed',6140);
 WITH RECURSIVE counts(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM counts WHERE n<462)
 INSERT INTO events(file_id,pos,end_pos,size,ts,type_code,type_name,server_id,txn_id,db_name,table_name,rows_count)
 SELECT 1,4+(n-1)*20746,4+n*20746,20746-(n=462)*12,73930+n%10,1,
 CASE WHEN n<=72 THEN 'QUERY' WHEN n<=283 THEN 'WRITE_ROWS_V2' WHEN n<=373 THEN 'UPDATE_ROWS_V2' WHEN n<=401 THEN 'DELETE_ROWS_V2' ELSE 'XID' END,
 1,1,'shop','orders',(n=73)*6140 FROM counts;
 INSERT INTO events(file_id,pos,end_pos,size,ts,type_code,type_name,server_id)
 SELECT id,11000000,11000080,80,73920,1,'QUERY',1 FROM files UNION ALL
 SELECT id,11000080,11000160,80,CASE WHEN id=3 THEN 74009 ELSE 74039 END,1,'QUERY',1 FROM files;
 INSERT INTO anomalies(file_id,detector,severity,event_pos,message) SELECT 1,'ddl','high',pos,'warning' FROM events WHERE id<=4;`)
	q := DashboardRequest{Panels: []DashboardPanelSpec{{ID: "a", Metric: "events", Bucket: 30}, {ID: "b", Metric: "throughput", Bucket: 10}, {ID: "c", Metric: "tables"}, {ID: "d", Metric: "anomalies"}, {ID: "e", Metric: "events", Sources: []string{DashboardSourceID("warehouse", "")}}}}
	q.Range = &DashboardInterval{73923, 74025}
	data, err := s.ReadDashboard(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	q.Snapshot = data.Snapshot
	q.Pin = &DashboardInterval{73930, 73940}
	data, err = s.ReadDashboard(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	p := data.Panels
	b := p[0].Summary
	if b.Total != 462 || b.Query != 72 || b.Insert != 211 || b.Update != 90 || b.Delete != 28 || b.Other != 61 || b.Findings != 4 || p[3].Total != 4 || p[2].Tables[0].Rows != 6140 || p[4].Summary.Total != 0 {
		t.Fatalf("unexpected spike %+v", b)
	}
	if rate := p[1].Summary.Rate; rate == nil || *rate != 936 {
		t.Fatalf("rates %v", p[1].Summary.Rates)
	}
	buckets := p[1].Buckets
	if buckets[0].Start != 73923 || buckets[len(buckets)-1].End != 74025 || buckets[9].Covered != 2 || *buckets[9].Rate != 0 {
		t.Fatalf("coverage %+v", buckets)
	}
}

func TestDashboardLimits(t *testing.T) {
	panel := DashboardPanelSpec{ID: "e", Metric: "events", Bucket: 1}
	for _, q := range []DashboardRequest{
		{Panels: []DashboardPanelSpec{panel, panel}},
		{Panels: make([]DashboardPanelSpec, 13)},
		{Panels: []DashboardPanelSpec{panel}, DashboardScope: DashboardScope{Sources: make([]string, 65)}},
		{Panels: []DashboardPanelSpec{panel}, DashboardScope: DashboardScope{Range: &DashboardInterval{0, 4097}}},
		{Panels: []DashboardPanelSpec{panel}, Pin: &DashboardInterval{1, 2}},
		{Panels: []DashboardPanelSpec{panel}, DashboardScope: DashboardScope{Range: &DashboardInterval{0, dashboardMaxRange + 1}}},
	} {
		if !errors.Is(ValidateDashboard(q), ErrDashboardInvalid) {
			t.Errorf("accepted %+v", q)
		}
	}
}

func TestDashboardOtherTypes(t *testing.T) {
	s := newTestStore(t)
	dashboardFixture(t, s, `
 INSERT INTO files(path,state,last_indexed_offset) VALUES('one','ready',404);
 INSERT INTO events(file_id,pos,end_pos,size,ts,type_code,type_name,server_id) VALUES
 (1,4,84,80,100,19,'TABLE_MAP',1),
 (1,84,164,80,100,39,'PARTIAL_UPDATE_ROWS',1),
 (1,164,244,80,101,16,'XID',1),
 (1,244,324,80,101,254,'UNKNOWN_0xFE',1);`)
	q := DashboardRequest{Panels: []DashboardPanelSpec{{ID: "e", Metric: "events", Bucket: 1}}}
	all, err := s.ReadDashboard(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	p := all.Panels[0]
	if p.Summary.Other != 3 || p.Summary.Update != 1 || p.Summary.OtherTypes["TABLE_MAP"] != 1 || p.Buckets[1].OtherTypes["UNKNOWN_0xFE"] != 1 {
		t.Fatalf("%+v", p)
	}
	q.Snapshot = all.Snapshot
	q.Pin = &DashboardInterval{101, 102}
	q.Operation = "other"
	filtered, err := s.ReadDashboard(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	b := filtered.Panels[0].Summary
	if b.Total != 2 || b.Other != 2 || b.OtherTypes["XID"] != 1 || b.OtherTypes["UNKNOWN_0xFE"] != 1 || len(b.OtherTypes) != 2 {
		t.Fatalf("%+v", b)
	}
}

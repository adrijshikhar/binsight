package store

import (
	"cmp"
	"context"
	"database/sql"
	"slices"

	"github.com/adrijshikhar/binsight/internal/sqlkw"
)

const eventOperation = `CASE e.type_name
 WHEN 'QUERY' THEN 'query'
 WHEN 'WRITE_ROWS_V1' THEN 'insert' WHEN 'WRITE_ROWS_V2' THEN 'insert'
 WHEN 'UPDATE_ROWS_V1' THEN 'update' WHEN 'UPDATE_ROWS_V2' THEN 'update' WHEN 'PARTIAL_UPDATE_ROWS' THEN 'update'
 WHEN 'DELETE_ROWS_V1' THEN 'delete' WHEN 'DELETE_ROWS_V2' THEN 'delete'
 ELSE 'other' END`

func (q DashboardScope) filter(args ...any) (string, []any) {
	where := ""
	if q.Database != "" {
		where += " AND e.db_name=?"
		args = append(args, q.Database)
	}
	if q.Table != "" {
		where += " AND e.table_name=?"
		args = append(args, q.Table)
	}
	if q.Operation != "" {
		where += " AND " + eventOperation + "=?"
		args = append(args, q.Operation)
	}
	return where, args
}

func (out *DashboardResponse) readPanel(ctx context.Context, tx *sql.Tx, q DashboardRequest, spec DashboardPanelSpec, files []dashboardFile, p *DashboardPanel) error {
	step := spec.step(out.Range)
	if spec.chart() {
		for start := out.Range.Start; start < out.Range.End; {
			end := min(out.Range.End, (start/step+1)*step)
			p.Buckets = append(p.Buckets, DashboardBucket{DashboardInterval: DashboardInterval{start, end}, Rates: map[string]float64{}})
			start = end
		}
		if out.Range.End-out.Range.Start == 1 {
			out.Ordered = true
		}
	}
	for _, f := range files {
		if d := q.Detail; d != nil && d.Panel == spec.ID && d.Source == f.ID {
			if err := out.detail(ctx, tx, f, q, p.Summary.DashboardInterval); err != nil {
				return err
			}
		}
		if spec.chart() {
			if err := p.events(ctx, tx, f, q, step, out.Range); err != nil {
				return err
			}
		}
		if spec.chart() || spec.Metric == "anomalies" {
			if f.findings != "" {
				if err := p.findings(ctx, tx, f, q, step, out.Range); err != nil {
					return err
				}
			}
		} else if spec.Metric == "tables" {
			if err := p.tables(ctx, tx, f, q); err != nil {
				return err
			}
		} else {
			rows, total, err := rankTransactions(ctx, tx, f, q, p.Summary.DashboardInterval, nil)
			if err != nil {
				return err
			}
			p.Total += total
			p.Transactions = append(p.Transactions, rows...)
		}
	}
	if spec.chart() {
		p.Total = p.Summary.Total
	}
	slices.SortStableFunc(p.Tables, func(a, b DashboardTable) int { return cmp.Compare(b.Rows, a.Rows) })
	slices.SortStableFunc(p.Transactions, func(a, b DashboardTransaction) int { return cmp.Compare(b.Bytes, a.Bytes) })
	p.Tables = p.Tables[:min(len(p.Tables), dashboardPageSize)]
	p.Transactions = p.Transactions[:min(len(p.Transactions), dashboardPageSize)]
	return nil
}

func (b *DashboardBucket) add(op, kind string, size int64, ddl bool, ref EvidenceRef, source string) {
	b.Total++
	b.Rates[source] += float64(size)
	switch op {
	case "query":
		b.Query++
	case "insert":
		b.Insert++
	case "update":
		b.Update++
	case "delete":
		b.Delete++
	default:
		b.Other++
		if b.OtherTypes == nil {
			b.OtherTypes = make(map[string]int64)
		}
		b.OtherTypes[kind]++
	}
	if ddl {
		b.DDL++
	}
	if b.Ref == nil || ddl {
		b.Ref = &ref
	}
}

func (b *DashboardBucket) finishSource(f dashboardFile) {
	bytes := b.Rates[f.ID]
	delete(b.Rates, f.ID)
	if f.Span == nil {
		return
	}
	duration := min(b.End, f.Span.End) - max(b.Start, f.Span.Start)
	if duration <= 0 {
		return
	}
	b.Covered++
	if f.Span.End-f.Span.Start <= 1 {
		return
	}
	rate := bytes / 1024 / float64(duration)
	b.Rates[f.ID] = rate
	if b.Rate == nil {
		b.Rate = new(float64)
	}
	*b.Rate += rate
}

func (p *DashboardPanel) events(ctx context.Context, tx *sql.Tx, f dashboardFile, q DashboardRequest, step int64, span DashboardInterval) error {
	where, args := q.filter(f.FileID, span.Start, span.End, f.boundary)
	ordered := span.End-span.Start == 1
	fields := "CASE WHEN e.type_name='QUERY' THEN e.summary ELSE '' END,e.type_name"
	order := " ORDER BY e.ts,e.id"
	if ordered {
		fields = "e.summary,e.type_name"
		order = " ORDER BY e.pos,e.id"
	}
	rows, err := tx.QueryContext(ctx, `SELECT e.id,e.pos,e.ts,e.size,`+eventOperation+","+fields+`
 FROM events e WHERE e.file_id=? AND e.ts>=? AND e.ts<? AND e.pos+e.size<=?`+where+order, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, pos, ts, size int64
		var op, summary, kind string
		if err := rows.Scan(&id, &pos, &ts, &size, &op, &summary, &kind); err != nil {
			return err
		}
		ref := f.ref(id, pos)
		if ordered && len(p.Ordered) < 100 {
			p.Ordered = append(p.Ordered, DashboardMember{Size: size, TS: ts, Summary: summary, Type: kind, Ref: ref})
		}
		ddl := op == "query" && sqlkw.IsDDL(summary)
		p.Buckets[ts/step-span.Start/step].add(op, kind, size, ddl, ref, f.ID)
		if ts >= p.Summary.Start && ts < p.Summary.End {
			p.Summary.add(op, kind, size, ddl, ref, f.ID)
		}
	}
	for i := range p.Buckets {
		p.Buckets[i].finishSource(f)
	}
	p.Summary.finishSource(f)
	return rows.Err()
}

func compareFinding(a, b DashboardFinding) int {
	rank := []string{"low", "medium", "high", "critical"}
	return cmp.Or(cmp.Compare(slices.Index(rank, b.Severity), slices.Index(rank, a.Severity)), cmp.Compare(b.TS, a.TS), cmp.Compare(a.ID, b.ID))
}

func (p *DashboardPanel) findings(ctx context.Context, tx *sql.Tx, f dashboardFile, q DashboardRequest, step int64, span DashboardInterval) error {
	where, args := q.filter(f.boundary, f.boundary, f.FileID)
	if where != "" {
		where = ` AND (e.id IS NOT NULL AND (1` + where + `) OR e.id IS NULL AND EXISTS(SELECT 1 FROM events e WHERE e.file_id=t.file_id AND e.txn_id=t.id` + where + `))`
		args = append(args, args[3:]...)
	}
	rows, err := tx.QueryContext(ctx, `SELECT a.id,a.severity,CASE WHEN a.detector='schema_churn' THEN coalesce(nullif(e.summary,''),a.message) ELSE a.message END,a.detector,coalesce(nullif(e.ts,0),t.commit_ts,0),coalesce(t.id,0),coalesce(e.id,0),coalesce(e.pos,0)
 FROM anomalies a LEFT JOIN events e ON e.id=(SELECT min(x.id) FROM events x WHERE x.file_id=a.file_id AND x.pos=a.event_pos AND x.pos+x.size<=?)
 LEFT JOIN txns t ON t.id=coalesce(nullif(a.txn_id,0),e.txn_id) AND t.file_id=a.file_id AND t.status='committed' AND t.end_pos<=?
 WHERE a.file_id=?`+where+` ORDER BY a.id`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		a := DashboardFinding{Source: f.ID, File: f.Name}
		var id, pos int64
		if err := rows.Scan(&a.ID, &a.Severity, &a.Statement, &a.Rule, &a.TS, &a.Txn, &id, &pos); err != nil {
			return err
		}
		if a.TS <= 0 {
			p.Untimed++
			continue
		}
		if a.TS < span.Start || a.TS >= span.End {
			continue
		}
		if id != 0 {
			ref := f.ref(id, pos)
			a.Ref = &ref
		}
		if len(p.Buckets) > 0 {
			b := &p.Buckets[a.TS/step-span.Start/step]
			b.Findings++
			if a.Ref != nil {
				b.Ref = a.Ref
			}
		}
		if a.TS >= p.Summary.Start && a.TS < p.Summary.End {
			p.Summary.Findings++
			if len(p.Buckets) == 0 {
				p.Total++
				index, _ := slices.BinarySearchFunc(p.Findings, a, compareFinding)
				if index < dashboardPageSize {
					p.Findings = slices.Insert(p.Findings, index, a)
					p.Findings = p.Findings[:min(len(p.Findings), dashboardPageSize)]
				}
			}
		}
	}
	return rows.Err()
}

const committedEvents = ` FROM txns t JOIN events e ON e.txn_id=t.id AND e.file_id=t.file_id
 WHERE t.file_id=? AND t.status='committed' AND t.end_pos<=? AND t.commit_ts>=? AND t.commit_ts<? AND e.pos+e.size<=?`

func (p *DashboardPanel) tables(ctx context.Context, tx *sql.Tx, f dashboardFile, q DashboardRequest) error {
	where, args := q.filter(f.FileID, f.boundary, p.Summary.Start, p.Summary.End, f.boundary)
	rows, err := tx.QueryContext(ctx, `SELECT e.db_name,e.table_name,
 sum(e.rows_count*(`+eventOperation+`='insert')),sum(e.rows_count*(`+eventOperation+`='update')),sum(e.rows_count*(`+eventOperation+`='delete')),sum(e.rows_count),count(*) over()`+committedEvents+where+`
 AND e.table_name<>'' AND e.rows_count>0 AND `+eventOperation+` IN ('insert','update','delete')
 GROUP BY e.db_name,e.table_name ORDER BY sum(e.rows_count) DESC,e.db_name,e.table_name LIMIT ?`, append(args, dashboardPageSize)...)
	if err != nil {
		return err
	}
	defer rows.Close()
	var total int64
	for rows.Next() {
		a := DashboardTable{Source: f.ID, File: f.Name}
		var db sql.NullString
		if err := rows.Scan(&db, &a.Table, &a.Insert, &a.Update, &a.Delete, &a.Rows, &total); err != nil {
			return err
		}
		a.Database = db.String
		p.Tables = append(p.Tables, a)
	}
	p.Total += total
	return rows.Err()
}

func rankTransactions(ctx context.Context, tx *sql.Tx, f dashboardFile, q DashboardRequest, span DashboardInterval, d *DashboardDetail) ([]DashboardTransaction, int64, error) {
	where, args := q.filter(f.FileID, f.boundary, span.Start, span.End, f.boundary)
	offset := 0
	if d != nil {
		if d.Txn != "" {
			where += " AND t.id=?"
			args = append(args, d.Txn)
		} else {
			where += " AND coalesce(e.db_name,'')=? AND e.table_name=? AND e.rows_count>0 AND " + eventOperation + " IN ('insert','update','delete')"
			args = append(args, d.Database, d.Table)
			offset = d.Page * dashboardPageSize
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT t.id,t.commit_ts,t.end_pos-t.start_pos,t.rows_inserted+t.rows_updated+t.rows_deleted,
 e.id,min(e.pos),count(*) over()`+committedEvents+where+`
 GROUP BY t.id ORDER BY t.end_pos-t.start_pos DESC,t.id LIMIT ? OFFSET ?`, append(args, dashboardPageSize, offset)...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	var total int64
	var result []DashboardTransaction
	for rows.Next() {
		a := DashboardTransaction{Source: f.ID, File: f.Name}
		var id, pos int64
		if err := rows.Scan(&a.Txn, &a.TS, &a.Bytes, &a.Rows, &id, &pos, &total); err != nil {
			return nil, 0, err
		}
		a.Ref = f.ref(id, pos)
		result = append(result, a)
	}
	return result, total, rows.Err()
}

func (out *DashboardResponse) detail(ctx context.Context, tx *sql.Tx, f dashboardFile, q DashboardRequest, span DashboardInterval) error {
	d := q.Detail
	ranked, total, err := rankTransactions(ctx, tx, f, q, span, d)
	if err != nil {
		return err
	}
	if d.Txn == "" {
		out.Transactions = ranked
		out.More = total > int64((d.Page+1)*dashboardPageSize)
		return nil
	}
	if total == 0 {
		return dashboardInvalid("transaction outside selected scope")
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,pos,ts,summary,type_name,size FROM events WHERE file_id=? AND txn_id=? AND pos+size<=? ORDER BY pos,id LIMIT ? OFFSET ?`, f.FileID, d.Txn, f.boundary, dashboardPageSize+1, d.Page*dashboardPageSize)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if len(out.Members) == dashboardPageSize {
			out.More = true
			break
		}
		var m DashboardMember
		var id, pos int64
		if err := rows.Scan(&id, &pos, &m.TS, &m.Summary, &m.Type, &m.Size); err != nil {
			return err
		}
		m.Ref = f.ref(id, pos)
		out.Members = append(out.Members, m)
	}
	return rows.Err()
}

package server

import (
	"context"
	"errors"
	"io"
	"strings"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/ddl"
	"github.com/adrijshikhar/binsight/internal/sqlkw"
	"github.com/adrijshikhar/binsight/internal/store"
)

type schemaFold struct {
	parser  ddl.Parser
	schema  *ddl.Schema
	partial bool
}

func newSchemaFold() *schemaFold {
	return &schemaFold{parser: ddl.NewVitessParser(), schema: ddl.NewSchema()}
}

func (fold *schemaFold) apply(db, sql string) {
	st, err := fold.parser.Parse(sql)
	if err != nil {
		// A failed parse could have changed any table.
		fold.partial = true
		return
	}
	if st.DB == "" {
		st.DB = db
	}
	if st.Create != nil && st.Create.DB == "" {
		st.Create.DB = st.DB
	}
	fold.schema.Apply(st)
}

// Rebuild from the full history after appended DDL or a missing schema.
func (srv *Server) buildSchema(fileID int64, path string) error {
	dec := srv.reg.ForRole(adapter.RoleIndexer)
	if dec == nil {
		return errors.New("no indexer adapter configured")
	}
	stream, err := dec.Decode(context.Background(), adapter.Source{Path: path}, adapter.DecodeOpts{})
	if err != nil {
		return err
	}
	defer stream.Close()

	fold := newSchemaFold()
	for {
		ev, err := stream.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		if ev.Decoded == nil || ev.Header.TypeName != "QUERY" {
			continue
		}
		sql := strings.TrimSpace(ev.Decoded.SQL)
		if !sqlkw.IsDDL(sql) { // skip BEGIN / DML without a full parse
			continue
		}
		fold.apply(ev.Decoded.DB, sql)
	}
	return srv.saveSchema(fileID, fold)
}

func (srv *Server) saveSchema(fileID int64, fold *schemaFold) error {
	if err := srv.store.ClearSchema(fileID); err != nil {
		return err
	}
	sch := fold.schema
	for _, t := range sch.Tables() {
		cols := make([]store.SchemaColumn, len(t.Columns))
		for i, c := range t.Columns {
			cols[i] = store.SchemaColumn{
				Ordinal:  i + 1,
				Name:     c.Name,
				DataType: c.DataType,
				IsPK:     c.IsPK,
				Nullable: c.Nullable,
			}
		}
		confidence := "full"
		if fold.partial {
			confidence = "partial"
		}
		if err := srv.store.UpsertTableSchema(fileID, t.DB, t.Name, cols, confidence); err != nil {
			return err
		}
	}

	var fks []store.FKey
	for _, t := range sch.Tables() {
		for _, fk := range t.FKeys {
			pdb := fk.ParentDB
			if pdb == "" {
				pdb = t.DB
			}
			fks = append(fks, store.FKey{
				ChildDB:     t.DB,
				ChildTable:  t.Name,
				ChildCols:   strings.Join(fk.ChildCols, ","),
				ParentDB:    pdb,
				ParentTable: fk.ParentTable,
				ParentCols:  strings.Join(fk.ParentCols, ","),
				OnDelete:    fk.OnDelete,
			})
		}
	}
	return srv.store.InsertFKeys(fileID, fks)
}

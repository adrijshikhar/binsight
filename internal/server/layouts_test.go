package server

import (
	"database/sql"
	"errors"
	"testing"
)

func TestLayoutRevisionAcrossReopen(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := openLayouts(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	d := layout{Name: "Investigate", Refresh: "paused", RelativeSeconds: 900}
	for range 3 {
		d, err = saveLayout(ctx, db, d)
		if err != nil {
			t.Fatal(err)
		}
	}
	results := make(chan error, 2)
	for _, name := range []string{"First", "Second"} {
		go func(d layout) { d.Name = name; _, err := saveLayout(ctx, db, d); results <- err }(d)
	}
	a, b := <-results, <-results
	if !((a == nil && errors.Is(b, sql.ErrNoRows)) || (b == nil && errors.Is(a, sql.ErrNoRows))) {
		t.Fatalf("expected one conflict, got %v and %v", a, b)
	}
	db.Close()
	db, err = openLayouts(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	list, err := listLayouts(ctx, db)
	if err != nil || len(list) != 1 || list[0].RelativeSeconds != 900 || list[0].Revision != 4 || list[0].ID != d.ID {
		t.Fatalf("%+v %v", list, err)
	}
}

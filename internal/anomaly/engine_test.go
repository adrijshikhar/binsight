package anomaly

import (
	"errors"
	"testing"

	"github.com/adrijshikhar/binsight/internal/store"
)

// fakeDetector emits a fixed number of findings (or errors).
type fakeDetector struct {
	name string
	n    int
	err  error
}

func (f fakeDetector) Name() string { return f.name }
func (f fakeDetector) Detect(s *store.Store, fileID int64, _ Thresholds) ([]*store.Anomaly, error) {
	if f.err != nil {
		return nil, f.err
	}
	out := make([]*store.Anomaly, f.n)
	for i := range out {
		out[i] = &store.Anomaly{FileID: fileID, Detector: f.name, Severity: SeverityLow, Message: "x"}
	}
	return out, nil
}

func TestEngineRunIdempotent(t *testing.T) {
	s := newStore(t)
	fid := seedFile(t, s)
	e := New(fakeDetector{name: "a", n: 2}, fakeDetector{name: "b", n: 1})

	if err := e.Run(s, fid, Thresholds{}); err != nil {
		t.Fatal(err)
	}
	first, _ := s.ListAnomalies(fid, "")
	if len(first) != 3 {
		t.Fatalf("want 3 after first run, got %d", len(first))
	}
	if err := e.Run(s, fid, Thresholds{}); err != nil {
		t.Fatal(err)
	}
	second, _ := s.ListAnomalies(fid, "")
	if len(second) != 3 {
		t.Fatalf("re-run not idempotent: got %d", len(second))
	}
}

func TestEngineSkipsErroringDetector(t *testing.T) {
	s := newStore(t)
	fid := seedFile(t, s)
	e := New(
		fakeDetector{name: "bad", err: errors.New("boom")},
		fakeDetector{name: "good", n: 2},
	)
	if err := e.Run(s, fid, Thresholds{}); err != nil {
		t.Fatalf("one bad detector must not fail the run: %v", err)
	}
	got, _ := s.ListAnomalies(fid, "")
	if len(got) != 2 {
		t.Fatalf("good detector findings should persist: got %d", len(got))
	}
}

func TestDefaultEngineRegistersAll(t *testing.T) {
	// six phase-1 detectors + cascade_risk + pos_wrap (uint32 end_log_pos
	// overflow on > 4 GiB files).
	if got := len(DefaultEngine().detectors); got != 8 {
		t.Fatalf("DefaultEngine should register 8 detectors, got %d", got)
	}
}

type delayedRule struct {
	started chan struct{}
	release chan struct{}
}

func (delayedRule) Name() string { return "delayed" }
func (d delayedRule) Detect(_ *store.Store, fileID int64, _ Thresholds) ([]*store.Anomaly, error) {
	close(d.started)
	<-d.release
	return []*store.Anomaly{{FileID: fileID, Detector: d.Name(), Severity: SeverityHigh, Message: "old"}}, nil
}

func TestDetectionSupersededDuringRule(t *testing.T) {
	for _, change := range []string{"threshold", "append", "newer-run"} {
		t.Run(change, func(t *testing.T) {
			s := newStore(t)
			id := seedFile(t, s)
			thr := DefaultThresholds()
			if err := New(fakeDetector{name: "initial", n: 1}).Run(s, id, thr); err != nil {
				t.Fatal(err)
			}
			read := func() store.Findings {
				t.Helper()
				got, err := s.ReadFindings(t.Context(), id, "")
				if err != nil {
					t.Fatal(err)
				}
				return got
			}
			before := read()
			d := delayedRule{make(chan struct{}), make(chan struct{})}
			done := make(chan error, 1)
			go func(thresholds Thresholds) { done <- New(d).Run(s, id, thresholds) }(thr)
			select {
			case <-d.started:
			case err := <-done:
				t.Fatalf("failed before rule: %v", err)
			}
			pending := read()
			if pending.Status != store.FindingsLoading || pending.Version == before.Version || pending.UpdatedAt != before.UpdatedAt || len(pending.Values) != 1 || pending.Values[0].Detector != "initial" {
				t.Fatalf("old findings disappeared while loading: %+v", pending)
			}
			switch change {
			case "threshold":
				thr.TxnRows++
				if err := s.SaveDetectionConfig("{}", thr.Key()); err != nil {
					t.Fatal(err)
				}
			case "append":
				f, err := s.GetFile(id)
				if err != nil {
					t.Fatal(err)
				}
				if err := s.BeginAppend(f); err != nil {
					t.Fatal(err)
				}
				f.LastIndexedOffset = 80
				if err := s.FinalizeAppend(f, nil); err != nil {
					t.Fatal(err)
				}
			}
			if change != "newer-run" {
				invalid := read()
				if invalid.Status != store.FindingsStale || invalid.Version == pending.Version {
					t.Fatalf("change not visible before rerun: %+v", invalid)
				}
			}
			if err := New(fakeDetector{name: "current", n: 2}).Run(s, id, thr); err != nil {
				t.Fatal(err)
			}
			current := read()
			close(d.release)
			if err := <-done; !errors.Is(err, store.ErrDetectionSuperseded) {
				t.Fatalf("old run returned %v", err)
			}
			got := read()
			if got.Version != current.Version || got.Status != store.FindingsReady || len(got.Values) != 2 || got.Values[0].Detector != "current" {
				t.Fatalf("older detection overwrote results: %+v", got)
			}
		})
	}
}

func TestFailedPublicationKeepsLastDatedResults(t *testing.T) {
	s := newStore(t)
	id := seedFile(t, s)
	thr := DefaultThresholds()
	e := New(fakeDetector{name: "rule", n: 1})
	if err := e.Run(s, id, thr); err != nil {
		t.Fatal(err)
	}
	before, err := s.ReadFindings(t.Context(), id, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.DB.Exec(`CREATE TRIGGER reject_results BEFORE INSERT ON anomalies BEGIN SELECT RAISE(ABORT,'denied'); END`); err != nil {
		t.Fatal(err)
	}
	if err := e.Run(s, id, thr); err == nil {
		t.Fatal("publication failure reported successful")
	}
	after, err := s.ReadFindings(t.Context(), id, "")
	if err != nil || after.Status != store.FindingsStale || after.Error == "" || after.Version == before.Version || after.UpdatedAt == "" || after.UpdatedAt != before.UpdatedAt || len(after.Values) != 1 || after.Values[0].ID != before.Values[0].ID {
		t.Fatalf("lost dated results after insert failure: %+v, %v", after, err)
	}
	summary, err := s.AnomalyFileSummary()
	if err != nil || summary[id].Count != 0 {
		t.Fatalf("stale results counted: %+v, %v", summary, err)
	}
}

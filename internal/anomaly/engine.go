package anomaly

import (
	"encoding/json"
	"errors"
	"log"
	"strings"

	"github.com/adrijshikhar/binsight/internal/store"
)

// Engine holds registered detectors and runs them over the index.
type Engine struct {
	detectors []Detector
}

// New returns an Engine with the given detectors registered.
func New(detectors ...Detector) *Engine {
	return &Engine{detectors: append([]Detector(nil), detectors...)}
}

// DefaultEngine registers the six phase-1 detectors plus the schema-aware
// cascade_risk detector, which reasons over the parsed FK graph to flag silent
// InnoDB cascade deletes that never appear in the binlog.
func DefaultEngine() *Engine {
	return New(
		HugeTxnBytes{},
		HugeTxnRows{},
		LongTxn{},
		IncompleteTxn{},
		BulkRowEvent{},
		SchemaChurn{},
		CascadeRisk{},
		PosWrap{},
	)
}

// Register adds a detector (used by tests and future code-registered rules).
func (e *Engine) Register(d Detector) { e.detectors = append(e.detectors, d) }

// Start reserves a publication while the caller still holds its configuration
// lock. The slow detector pass must run after the caller releases that lock.
func Start(s *store.Store, fileID int64, t Thresholds) (store.DetectionRun, error) {
	return s.BeginDetection(fileID, t.Key())
}

func (t Thresholds) Key() string {
	b, _ := json.Marshal(t) // fixed set of int64 fields
	return string(b)
}

// Run preserves the original contract for callers that accept partial
// results. Status-aware callers use RunPrepared to distinguish the outcomes.
func (e *Engine) Run(s *store.Store, fileID int64, t Thresholds) error {
	run, err := Start(s, fileID, t)
	if err != nil {
		return err
	}
	err = e.RunPrepared(s, run, t)
	if errors.Is(err, ErrPartialDetection) {
		return nil
	}
	return err
}

var ErrPartialDetection = errors.New("some detection rules failed")

// RunPrepared stages all rule results outside the database. A failed rule
// cannot clear prior results or make the other rules disappear mid-read.
func (e *Engine) RunPrepared(s *store.Store, run store.DetectionRun, t Thresholds) error {
	var all []*store.Anomaly
	var failed []string
	for _, d := range e.detectors {
		found, err := d.Detect(s, run.FileID, t)
		if err != nil {
			log.Printf("detector %s on file %d: %v", d.Name(), run.FileID, err)
			failed = append(failed, d.Name())
			continue
		}
		all = append(all, found...)
	}
	status, message := store.FindingsReady, ""
	var failure error
	if len(failed) > 0 {
		message = "Detection failed for " + strings.Join(failed, ", ") + "."
		if len(failed) == len(e.detectors) {
			status, failure = store.FindingsError, errors.New(message)
		} else {
			status, failure = store.FindingsPartial, ErrPartialDetection
		}
	}
	if err := s.PublishDetection(run, all, status, message); err != nil {
		if errors.Is(err, store.ErrDetectionSuperseded) {
			return err
		}
		// A failed replacement rolled back. Keep the previous rows and date
		// while recording why there is no current result.
		return errors.Join(err, s.PublishDetection(run, nil, store.FindingsError, "Could not save detection results."))
	}
	return failure
}

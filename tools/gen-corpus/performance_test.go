package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPerformanceInventory(t *testing.T) {
	if !withinTarget(90000000, 100000000) || !withinTarget(110000000, 100000000) || withinTarget(89999999, 100000000) || withinTarget(110000001, 100000000) {
		t.Fatal("expected inclusive 10% tolerance")
	}
	if crosses4GiB([]int64{2500000000, 2500000000}) || !crosses4GiB([]int64{4294967297}) {
		t.Fatal("expected a single file over 4 GiB")
	}
	a, b, c := "mysql-bin.000001", "mysql-bin.000002", "mysql-bin.000003"
	if validateSegments([]string{a, b, c}) != nil || validateSegments([]string{a, c}) == nil || validateSegments([]string{a, b, b}) == nil {
		t.Fatal("expected contiguous unique logs in server order")
	}
}

func withinTarget(actual, target int64) bool {
	return target > 0 && actual >= target-target/10 && actual-target <= target/10
}

func crosses4GiB(sizes []int64) bool {
	for _, size := range sizes {
		if size > 1<<32 {
			return true
		}
	}
	return false
}

func validateSegments(names []string) error {
	if len(names) == 0 {
		return fmt.Errorf("no binlogs")
	}
	for i, n := range names {
		if n != fmt.Sprintf("mysql-bin.%06d", i+1) {
			return fmt.Errorf("unexpected log %q at index %d", n, i)
		}
	}
	return nil
}

type workloadManifest struct {
	Recipe string           `json:"recipe"`
	Server string           `json:"server_version"`
	Shape  string           `json:"shape"`
	Target int64            `json:"target_bytes"`
	Actual int64            `json:"actual_bytes"`
	Files  []performanceLog `json:"files"`
}

type performanceLog struct {
	Name         string             `json:"name"`
	Bytes        int64              `json:"bytes"`
	SHA256       string             `json:"sha256"`
	Events       int64              `json:"events"`
	MaxEvent     int64              `json:"max_event_bytes"`
	Transactions int64              `json:"transactions"`
	Tables       int                `json:"tables"`
	Stats        []performanceTable `json:"table_stats"`
	Findings     []expectedFinding  `json:"findings"`
	Append       map[string]int64   `json:"append"`
	Boundary     []map[string]int64 `json:"boundary,omitempty"`
}

type performanceTable struct {
	DB      string `json:"db_name"`
	Table   string `json:"table_name"`
	Inserts int64  `json:"inserts"`
	Updates int64  `json:"updates"`
	Deletes int64  `json:"deletes"`
	Rows    int64  `json:"rows_total"`
	Bytes   int64  `json:"bytes_total"`
	Maps    int64  `json:"table_map_count"`
}

type expectedFinding struct {
	Detector string `json:"detector"`
	Severity string `json:"severity"`
	Position int64  `json:"position,omitempty"`
	Txn      int64  `json:"txn_start,omitempty"`
}

func requireSpace(t *testing.T, need int64, cmd ...string) {
	t.Helper()
	out, err := capture(cmd[0], cmd[1:]...)
	lines := strings.Split(strings.TrimSpace(out), "\n")
	fields := strings.Fields(lines[len(lines)-1])
	if err != nil || len(fields) < 4 {
		t.Fatalf("%v: %s (%v)", cmd, out, err)
	}
	available, err := strconv.ParseInt(fields[3], 10, 64)
	if err != nil || available*1024 < need {
		t.Fatalf("need %d bytes: %s", need, out)
	}
}

func TestGeneratePerformance(t *testing.T) {
	if os.Getenv("PERF_GENERATE") != "1" {
		t.Skip("set PERF_GENERATE=1 to run Docker")
	}
	dest, shape := os.Getenv("PERF_CASE"), os.Getenv("PERF_SHAPE")
	target, err := strconv.ParseInt(os.Getenv("PERF_BYTES"), 10, 64)
	if err != nil || target < 10_000_000 || target > 10_000_000_000 || (shape != "bulk" && shape != "commits") || !filepath.IsAbs(dest) || dest != filepath.Clean(dest) {
		t.Fatal("set PERF_CASE to a fresh absolute directory, PERF_SHAPE to bulk/commits, PERF_BYTES to 10 MB–10 GB")
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(dest))
	if err != nil {
		t.Fatal(err)
	}
	for dir := parent; ; dir = filepath.Dir(dir) {
		if _, err := os.Lstat(filepath.Join(dir, ".git")); !os.IsNotExist(err) {
			t.Fatalf("refusing repository under %s", dir)
		}
		if dir == filepath.Dir(dir) {
			break
		}
	}
	requireSpace(t, target*3, "df", "-Pk", parent)
	if err := os.Mkdir(dest, 0700); err != nil {
		t.Fatal(err)
	}
	logs := filepath.Join(dest, "logs")
	if err := os.Mkdir(logs, 0700); err != nil {
		t.Fatal(err)
	}
	c, _ := findConfig("8.0")
	client := clientCmd(c.Image)
	args := []string{"run", "-d", "--network", "none", "-e", "MYSQL_ALLOW_EMPTY_PASSWORD=yes",
		"--mount", "type=bind,source=" + logs + ",target=/export", c.Image,
		"--server-id=1", "--log-bin=mysql-bin", "--binlog-format=" + c.Format,
		"--gtid-mode=" + c.GTIDMode, "--enforce-gtid-consistency=ON",
		"--sync-binlog=0", "--innodb-flush-log-at-trx-commit=2"}
	// Docker chooses a unique name. Retain the exact ID for cleanup, including anonymous volumes.
	id, err := capture("docker", append(args, c.ExtraSrv...)...)
	if err != nil {
		t.Fatal(err)
	}
	id = strings.TrimSpace(id)
	t.Logf("producer %s", id)
	t.Cleanup(func() {
		if err := run("docker", "rm", "-fv", id); err != nil {
			t.Error(err)
		}
	})
	if err := waitHealthy(id, client, 120*time.Second); err != nil {
		t.Fatal(err)
	}
	requireSpace(t, target*3, "docker", "exec", id, "df", "-Pk", "/var/lib/mysql")
	query := func(sql string) string {
		result, err := capture("docker", "exec", id, client, "-uroot", "-NB", "-e", sql)
		if err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return strings.TrimSpace(result)
	}
	m := workloadManifest{Shape: shape, Target: target, Server: query("SELECT VERSION()")}
	// Calibrated with the pinned image using 100 small commits and ten bulk batches.
	width, batchSize := int64(1), int64(12_825)
	if shape == "bulk" {
		width, batchSize = 512, 2_088_000
	}
	var sql strings.Builder
	sql.WriteString(resetStmt(m.Server) + "\n")
	// Keep each ordinary segment below max_binlog_size. MySQL rotates on
	// COMMIT of the oversized transaction, leaving room for a normal tail.
	type segment struct{ batches, transactions int64 }
	var counts []segment
	add := func(bytes, giant int64) {
		n := (bytes + batchSize/2) / batchSize
		fmt.Fprintf(&sql, "CALL segment(%d,%d,%d);\n", n, width, giant)
		// Three CREATEs, one audit seed, two scratch commits and TRUNCATE.
		txns := n + 7
		if giant > 0 {
			txns++
		}
		counts = append(counts, segment{n + giant, txns})
		if giant == 0 {
			sql.WriteString("FLUSH BINARY LOGS;\n")
		}
	}
	left := target
	crossing := shape == "bulk" && target == 5_000_000_000
	if crossing {
		if query("SELECT @@max_binlog_cache_size >= 5000000000") != "1" {
			t.Fatal("producer cannot cache crossing transaction")
		}
		add(100_000_000, 4_400_000_000/batchSize)
		left = 500_000_000
	}
	for left > 0 {
		size := min(left, int64(1_000_000_000))
		add(size, 0)
		left -= size
	}
	m.Recipe = sql.String()
	if err := applySQL(id, client, mustRead("workload/performance.sql")+m.Recipe); err != nil {
		t.Fatal(err)
	}
	var names []string
	var sizes []int64
	for _, row := range strings.Split(query("SHOW BINARY LOGS"), "\n") {
		fields := strings.Fields(row)
		if len(fields) != 3 {
			t.Fatal(row)
		}
		size, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, fields[0])
		sizes = append(sizes, size)
	}
	if err := validateSegments(names); err != nil {
		t.Fatal(err)
	}
	if len(names) != len(counts)+1 || (crossing && !crosses4GiB(sizes)) {
		t.Fatalf("unexpected rotations: %v", sizes)
	}
	last := names[len(names)-1]
	headers := strings.Split(query("SHOW BINLOG EVENTS IN '"+last+"' LIMIT 3"), "\n")
	if len(headers) != 2 || !strings.Contains(headers[0], "\tFormat_desc\t") || !strings.Contains(headers[1], "\tPrevious_gtids\t") {
		t.Fatalf("final log %s is not empty", last)
	}
	for i, n := range counts {
		path := filepath.Join(logs, names[i])
		// Preserve host ownership on Linux bind mounts.
		if err := os.WriteFile(path, nil, 0600); err != nil {
			t.Fatal(err)
		}
		if err := run("docker", "exec", id, "cp", "/var/lib/mysql/"+names[i], "/export/"+names[i]); err != nil {
			t.Fatal(err)
		}

		f := inventory(t, path, sizes[i], n.batches, width, i == 0)
		if f.Transactions != n.transactions {
			t.Fatalf("%s: got %d transactions, want %d", f.Name, f.Transactions, n.transactions)
		}
		m.Files = append(m.Files, f)
		m.Actual += f.Bytes
		t.Logf("%s: %d bytes, %d events, %d txns", f.Name, f.Bytes, f.Events, f.Transactions)
	}
	if !withinTarget(m.Actual, target) {
		t.Fatalf("got %d bytes for target %d", m.Actual, target)
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dest, "manifest.json"), append(data, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
}

// Walk the producer's v4 headers using physical offsets, independent of
// Binsight. Only QUERY and TABLE_MAP need their small bodies inspected.
func inventory(t *testing.T, path string, size, n, width int64, first bool) performanceLog {
	t.Helper()
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	h := sha256.New()
	r := bufio.NewReaderSize(io.TeeReader(file, h), 64<<10)
	magic, err := r.Peek(4)
	if err != nil || string(magic) != "\xfebin" {
		t.Fatal("missing binlog magic")
	}
	r.Discard(4)
	auditInsert := int64(0)
	if first {
		auditInsert = 1
	}
	rows := n * width
	f := performanceLog{Name: filepath.Base(path), Bytes: size, Tables: 3, Stats: []performanceTable{
		{DB: "shop", Table: "orders", Inserts: rows, Updates: rows, Deletes: rows, Rows: rows * 3},
		{DB: "shop", Table: "audit_log", Inserts: auditInsert, Updates: n + 1 - auditInsert, Rows: n + 1},
		{DB: "shop", Table: "scratch", Inserts: 2, Rows: 2},
	}}
	var header [19]byte
	var cuts [3]int64
	var table *performanceTable
	var start, ts, prior int64
	var oversized bool
	for pos := int64(4); pos < size; {
		if _, err := io.ReadFull(r, header[:]); err != nil {
			t.Fatal(err)
		}
		length := int64(binary.LittleEndian.Uint32(header[9:]))
		end := pos + length
		if length < 23 || end > size {
			t.Fatalf("invalid event %d at %d", length, pos)
		}
		f.Events++
		f.MaxEvent = max(f.MaxEvent, length)
		if size > 1<<32 && pos < 1<<32 && end >= 1<<32 {
			f.Boundary = append(f.Boundary, map[string]int64{"position": prior, "bytes": pos - prior}, map[string]int64{"position": pos, "bytes": length})
		} else if prior < 1<<32 && pos >= 1<<32 {
			f.Boundary = append(f.Boundary, map[string]int64{"position": pos, "bytes": length})
		}
		stamp := int64(binary.LittleEndian.Uint32(header[:]))
		switch header[4] {
		case 33: // GTID
			f.Transactions++
			start, ts = pos, stamp
		case 16: // XID
			cuts = [3]int64{cuts[1], cuts[2], end}
			if stamp-ts >= 60 {
				f.Findings = append(f.Findings, expectedFinding{Detector: "long_txn", Severity: "low", Txn: start})
			}
			if end-start > 1<<32 {
				oversized = true
				f.Findings = append(f.Findings,
					expectedFinding{Detector: "huge_txn_rows", Severity: "medium", Txn: start},
					expectedFinding{Detector: "pos_wrap", Severity: "critical"},
					expectedFinding{Detector: "pos_wrap", Severity: "critical", Txn: start})
			}
		case 2, 19:
			body, err := r.Peek(int(length) - 19)
			if err != nil {
				t.Fatal(err)
			}
			text := string(body[:len(body)-4])
			switch {
			case header[4] == 19:
				table = nil
				for i, s := range f.Stats {
					if strings.Contains(text, "shop\x00"+string(byte(len(s.Table)))+s.Table+"\x00") {
						table = &f.Stats[i]
						table.Maps++
						break
					}
				}
				if table == nil {
					t.Fatalf("unknown table map at %d", pos)
				}
			case strings.Contains(text, "CREATE TABLE"):
				f.Findings = append(f.Findings, expectedFinding{Detector: "schema_churn", Severity: "low", Position: pos})
			case strings.HasSuffix(text, "TRUNCATE TABLE scratch"):
				f.Findings = append(f.Findings, expectedFinding{Detector: "schema_churn", Severity: "high", Position: pos})
				f.Append = map[string]int64{"prefix": cuts[0], "committed": cuts[1], "partial": cuts[1] + 10, "completed": cuts[2], "ddl": end}
			}
		case 30, 31, 32:
			if table == nil {
				t.Fatalf("missing table map at %d", pos)
			}
			table.Bytes += length
		}
		if _, err := r.Discard(int(length) - 19); err != nil {
			t.Fatal(err)
		}
		prior, pos = pos, end
	}
	if _, err := r.ReadByte(); err != io.EOF {
		t.Fatal("unexpected bytes after final event")
	}
	f.SHA256 = fmt.Sprintf("%x", h.Sum(nil))
	if size > 1<<32 && !oversized {
		t.Fatal("expected a single transaction over 4 GiB")
	}
	if f.Append["prefix"] == 0 || f.Stats[0].Maps != n*3 || f.Stats[1].Maps != n+1 ||
		f.Stats[2].Maps != 2 || f.Stats[2].Bytes == 0 || len(f.Findings) < 4 {
		t.Fatalf("unexpected workload: %+v", f)
	}
	return f
}

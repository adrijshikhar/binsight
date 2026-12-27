package main

import (
	"bytes"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/adrijshikhar/binsight/internal/config"
	"github.com/adrijshikhar/binsight/internal/store"
)

func TestServeArgs(t *testing.T) {
	for _, tc := range []struct {
		args      []string
		wantWatch string
		bad       bool
	}{
		{nil, "", false}, {[]string{"file.bin"}, "file.bin", false}, {[]string{"/data"}, "/data", false},
		{[]string{"--port", "8081", "--bind", "::1", "--data-dir", "/tmp/data", "--ui-dir", "/tmp/ui", "--api-only", "/data"}, "/data", false},
		{[]string{"--bad"}, "", true}, {[]string{"one", "two"}, "", true}, {[]string{"--port", "65536"}, "", true},
	} {
		opts, err := parseServeArgs(tc.args)
		if (err != nil) != tc.bad {
			t.Fatalf("%v: error %v", tc.args, err)
		}
		if !tc.bad && opts.watch != tc.wantWatch {
			t.Fatalf("%v: watch %q", tc.args, opts.watch)
		}
		if len(tc.args) > 2 && !tc.bad && (!opts.portSet || opts.port != 8081 || opts.bind != "::1" || opts.dataDir != "/tmp/data" || opts.uiDir != "/tmp/ui" || !opts.apiOnly) {
			t.Fatalf("options: %+v", opts)
		}
	}
}

func TestCLIConfigFallbackAndPersistence(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "index.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	getenv := func(string) string { return "" }
	cfg, err := config.LoadCLI(st, getenv)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.WatchDir != "." {
		t.Fatalf("fallback %q", cfg.WatchDir)
	}
	cfg.WatchDir = "/saved"
	if err := config.Save(st, cfg); err != nil {
		t.Fatal(err)
	}
	cfg, err = config.LoadCLI(st, getenv)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.WatchDir != "/saved" {
		t.Fatalf("saved %q", cfg.WatchDir)
	}
	cfg, err = config.LoadCLI(st, func(k string) string {
		if k == "BINSIGHT_WATCH_DIR" {
			return "/env"
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.WatchDir != "/env" {
		t.Fatalf("env %q", cfg.WatchDir)
	}
}

func TestServeConfigExplicitOverrides(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "index.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	opts := serveOptions{port: 9090, portSet: true, watch: "/explicit"}
	cfg, err := loadServeConfig(st, opts, dir, func(key string) string {
		switch key {
		case "BINSIGHT_PORT":
			return "invalid"
		case "BINSIGHT_WATCH_DIR":
			return "/env"
		case "BINSIGHT_DATA_DIR":
			return "/other"
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 9090 || cfg.WatchDir != "/explicit" || cfg.DataDir != dir || cfg.SpoolDir() != filepath.Join(dir, "spool") {
		t.Fatalf("config: %+v", cfg)
	}
}

func TestServeProcess(t *testing.T) {
	root := t.TempDir()
	binary := filepath.Join(root, "binsight")
	args := []string{"build"}
	if apiOnlyTestBuild {
		args = append(args, "-tags", "api_only")
	}
	args = append(args, "-o", binary, ".")
	build := exec.Command("go", args...)
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	env := []string{}
	for _, e := range os.Environ() {
		if !strings.HasPrefix(e, "BINSIGHT_") {
			env = append(env, e)
		}
	}
	for _, help := range []string{"--help", "-h"} {
		cmd := exec.Command(binary, "serve", help)
		cmd.Env = env
		if out, err := cmd.CombinedOutput(); err != nil || !bytes.Contains(out, []byte("-api-only")) || bytes.Contains(out, []byte("help requested")) {
			t.Fatalf("serve %s: %q %v", help, out, err)
		}
	}
	var versionLine string
	for _, alias := range []string{"version", "--version", "-v"} {
		cmd := exec.Command(binary, alias)
		cmd.Env = env
		out, err := cmd.Output()
		if versionLine == "" {
			versionLine = string(out)
		}
		if err != nil || string(out) != versionLine || !strings.HasPrefix(versionLine, "binsight ") {
			t.Fatalf("%s: %q %v", alias, out, err)
		}
	}
	dir := filepath.Join(root, "selected data")
	watch := filepath.Join(root, "watch path")
	if err := os.MkdirAll(watch, 0755); err != nil {
		t.Fatal(err)
	}
	commonEnv := append(env, "BINSIGHT_PORT=invalid", "BINSIGHT_BIND=0.0.0.0", "BINSIGHT_DATA_DIR="+filepath.Join(root, "wrong"), "BINSIGHT_STREAM_ENABLED=true", "BINSIGHT_STREAM_HOST=127.0.0.1", "BINSIGHT_STREAM_PORT=1", "BINSIGHT_STREAM_USER=test")
	invalid := exec.Command(binary, "serve", "--port", "8081", "--data-dir", dir, "--ui-dir", filepath.Join(root, "missing"), watch)
	invalid.Env = commonEnv
	if out, err := invalid.CombinedOutput(); err == nil || !bytes.Contains(out, []byte("configure handler")) {
		t.Fatalf("invalid UI: %s (%v)", out, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "spool")); !os.IsNotExist(err) {
		t.Fatalf("workers started before handler validation: %v", err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	cmd := exec.Command(binary, "serve", "--port", strconv.Itoa(port), "--bind", "127.0.0.1", "--data-dir", dir, "--api-only", "--ui-dir", filepath.Join(root, "missing"), watch)
	cmd.Env = commonEnv
	var output bytes.Buffer
	cmd.Stdout = &output
	cmd.Stderr = &output
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	url := "http://127.0.0.1:" + strconv.Itoa(port) + "/api/health"
	client := &http.Client{Timeout: time.Second}
	var response *http.Response
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); {
		response, err = client.Get(url)
		if err == nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("health: %v", err)
	}
	defer response.Body.Close()
	guardReq, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	guardReq.Host = "example.com"
	guardResp, err := client.Do(guardReq)
	if err != nil {
		t.Fatal(err)
	}
	guardResp.Body.Close()
	if guardResp.StatusCode != http.StatusForbidden {
		t.Fatalf("host guard status: %d", guardResp.StatusCode)
	}
	var health struct {
		Version string `json:"version"`
		UIMode  string `json:"ui_mode"`
	}
	if err := json.NewDecoder(response.Body).Decode(&health); err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK || formatVersion(health.Version) != versionLine || health.UIMode != "api-only" {
		t.Fatalf("health: %d %+v", response.StatusCode, health)
	}
	for _, path := range []string{filepath.Join(dir, "index.db"), filepath.Join(dir, "spool")} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "wrong")); !os.IsNotExist(err) {
		t.Fatalf("environment data directory used: %v", err)
	}
}

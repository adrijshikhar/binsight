package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/adrijshikhar/binsight/internal/adapter"
	"github.com/adrijshikhar/binsight/internal/adapter/execadapter"
	"github.com/adrijshikhar/binsight/internal/adapter/gomysql"
	"github.com/adrijshikhar/binsight/internal/adapter/mysqlbinlog"
	"github.com/adrijshikhar/binsight/internal/config"
	"github.com/adrijshikhar/binsight/internal/server"
	"github.com/adrijshikhar/binsight/internal/store"
)

// version is stamped by -ldflags "-X main.version=…" in the GoReleaser and
// Docker builds. A plain `go install` cannot pass ldflags, so it stays "dev"
// there and resolveVersion falls back to the module version below.
var version = "dev"

func formatVersion(v string) string {
	return "binsight " + v + "\n"
}

// resolveVersion picks the most trustworthy version available. stamped is the
// ldflags value; buildRev is the module version from the build info, which Go
// records for `go install module@vX.Y.Z` and sets to "(devel)" for a local
// build from source.
func resolveVersion(stamped, buildRev string) string {
	if stamped != "dev" && stamped != "" {
		return stamped
	}
	if buildRev != "" && buildRev != "(devel)" {
		return buildRev
	}
	return stamped
}

// currentVersion resolves the version using this binary's real build info.
func currentVersion() string {
	var buildRev string
	if bi, ok := debug.ReadBuildInfo(); ok {
		buildRev = bi.Main.Version
	}
	return resolveVersion(version, buildRev)
}

func main() {
	if len(os.Args) >= 2 {
		switch os.Args[1] {
		case "version", "--version", "-v":
			fmt.Print(formatVersion(currentVersion()))
			os.Exit(0)
		}
	}
	if len(os.Args) < 2 || os.Args[1] != "serve" {
		fmt.Fprintln(os.Stderr, "usage: binsight serve <dir-or-file>")
		os.Exit(2)
	}
	opts, err := parseServeArgs(os.Args[2:])
	if err == flag.ErrHelp {
		return
	}
	if err != nil {
		log.Fatal(err)
	}
	dataDir := opts.dataDir
	if dataDir == "" {
		dataDir = os.Getenv("BINSIGHT_DATA_DIR")
	}
	if dataDir == "" {
		home, _ := os.UserHomeDir()
		dataDir = filepath.Join(home, ".binsight")
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		log.Fatalf("create data dir: %v", err)
	}

	st, err := store.Open(filepath.Join(dataDir, "index.db"))
	if err != nil {
		log.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfg, err := loadServeConfig(st, opts, dataDir, os.Getenv)
	if err != nil {
		log.Fatalf("load config: %v", err)
	}
	bind := opts.bind
	if bind == "" {
		bind = os.Getenv("BINSIGHT_BIND")
	}
	if bind == "" {
		bind = "127.0.0.1"
	}

	reg := adapter.NewRegistry()
	reg.Register(gomysql.New())
	mbl := mysqlbinlog.New(cfg.MysqlbinlogPath)
	if _, err := mbl.Available(); err == nil {
		reg.Register(mbl)
	} else {
		log.Printf("mysqlbinlog adapter disabled: %v", err)
	}

	registerExecAdapters(reg)

	if err := reg.SetRole(adapter.RoleIndexer, cfg.Roles.Indexer); err != nil {
		log.Fatalf("indexer role: %v", err)
	}
	if err := reg.SetRole(adapter.RoleDetail, cfg.Roles.Detail); err != nil {
		log.Fatalf("detail role: %v", err)
	}
	var diff []string
	for _, n := range cfg.Roles.Diff {
		if reg.Get(n) != nil {
			diff = append(diff, n)
		}
	}
	if err := reg.SetDiffSet(diff); err != nil {
		log.Fatalf("diff set: %v", err)
	}

	srv := server.New(st, reg, cfg)
	var origins []string
	if raw := os.Getenv("BINSIGHT_DEV_CORS_ORIGINS"); raw != "" {
		origins = strings.Split(raw, ",")
	}
	handler, err := srv.HandlerWithOptions(server.Options{APIOnly: opts.apiOnly, UIDir: opts.uiDir, Version: currentVersion(), Bind: bind, DevCORSOrigins: origins})
	if err != nil {
		log.Fatalf("configure handler: %v", err)
	}
	go func() {
		if err := srv.ScanAndIndex(); err != nil {
			log.Printf("initial scan: %v", err)
		}
	}()

	// No graceful-shutdown path; Background is intentional (watcher runs for the
	// process lifetime).
	srv.StartWatch(context.Background())
	srv.StartStream(context.Background())

	// Bind loopback by default — the UI surfaces decoded binlog row data and
	// has no authentication. Set BINSIGHT_BIND=0.0.0.0 to deliberately expose it
	// (only behind a trusted network / reverse proxy).
	addr := net.JoinHostPort(bind, strconv.Itoa(cfg.Port))
	log.Printf("binsight listening on http://%s (watching %s)", addr, cfg.WatchDir)
	// No WriteTimeout: the SSE endpoint holds connections open indefinitely.
	// ReadHeaderTimeout guards against slowloris-style header stalls.
	srv2 := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Fatal(srv2.ListenAndServe())
}

type serveOptions struct {
	port                        int
	portSet                     bool
	bind, dataDir, uiDir, watch string
	apiOnly                     bool
}

func loadServeConfig(st *store.Store, opts serveOptions, dataDir string, getenv func(string) string) (*config.Config, error) {
	if opts.portSet {
		original := getenv
		getenv = func(key string) string {
			if key == "BINSIGHT_PORT" {
				return strconv.Itoa(opts.port)
			}
			return original(key)
		}
	}
	cfg, err := config.LoadCLI(st, getenv)
	if err != nil {
		return nil, err
	}
	if opts.watch != "" {
		cfg.WatchDir = opts.watch
	}
	cfg.DataDir = dataDir
	return cfg, nil
}

func parseServeArgs(args []string) (serveOptions, error) {
	var opts serveOptions
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.IntVar(&opts.port, "port", 0, "listen port")
	flags.StringVar(&opts.bind, "bind", "", "listen address")
	flags.StringVar(&opts.dataDir, "data-dir", "", "data directory")
	flags.StringVar(&opts.uiDir, "ui-dir", "", "UI directory")
	flags.BoolVar(&opts.apiOnly, "api-only", false, "disable UI")
	if err := flags.Parse(args); err != nil {
		return opts, err
	}
	uiDirSet := false
	flags.Visit(func(f *flag.Flag) {
		if f.Name == "port" {
			opts.portSet = true
		}
		if f.Name == "ui-dir" {
			uiDirSet = true
		}
	})
	if uiDirSet && opts.uiDir == "" && !opts.apiOnly {
		return opts, fmt.Errorf("ui-dir must not be empty")
	}
	if opts.portSet && (opts.port < 1 || opts.port > 65535) {
		return opts, fmt.Errorf("port must be between 1 and 65535")
	}
	if flags.NArg() > 1 {
		return opts, fmt.Errorf("serve accepts at most one path")
	}
	if flags.NArg() == 1 {
		opts.watch = flags.Arg(0)
	}
	return opts, nil
}

// registerExecAdapters registers JSON-lines sidecar adapters declared via
// BINSIGHT_EXEC_ADAPTERS — the phase-2 path for connector-java/python parsers:
//
//	BINSIGHT_EXEC_ADAPTERS='[{"name":"connector-java","cmd":["java","-jar","adapter.jar"],
//	  "capabilities":{"FullScan":true,"SeekDecode":true,"RowImages":true}}]'
func registerExecAdapters(reg *adapter.Registry) {
	raw := os.Getenv("BINSIGHT_EXEC_ADAPTERS")
	if raw == "" {
		return
	}
	var specs []struct {
		Name         string               `json:"name"`
		Cmd          []string             `json:"cmd"`
		Capabilities adapter.Capabilities `json:"capabilities"`
	}
	if err := json.Unmarshal([]byte(raw), &specs); err != nil {
		log.Fatalf("BINSIGHT_EXEC_ADAPTERS: invalid JSON: %v", err)
	}
	for _, sp := range specs {
		if sp.Name == "" || len(sp.Cmd) == 0 {
			log.Fatalf("BINSIGHT_EXEC_ADAPTERS: each entry needs name and cmd")
		}
		reg.Register(execadapter.New(sp.Name, sp.Cmd, sp.Capabilities))
		log.Printf("registered exec adapter %q (%v)", sp.Name, sp.Cmd)
	}
}

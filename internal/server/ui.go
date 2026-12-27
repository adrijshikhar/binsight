package server

import (
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

type directoryFS string

func (dir directoryFS) Open(name string) (fs.File, error) {
	if !fs.ValidPath(name) {
		return nil, fs.ErrInvalid
	}
	return os.OpenInRoot(string(dir), filepath.FromSlash(name))
}

var fingerprintedAsset = regexp.MustCompile(`-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$`)

func selectUI(opts Options) (http.Handler, string, error) {
	if opts.APIOnly {
		return http.NotFoundHandler(), "api-only", nil
	}
	var assets fs.FS
	mode := "embedded"
	if opts.UIDir != "" {
		info, err := os.Stat(opts.UIDir)
		if err != nil {
			return nil, "", fmt.Errorf("UI directory: %w", err)
		}
		if !info.IsDir() {
			return nil, "", fmt.Errorf("UI directory %q is not a directory", opts.UIDir)
		}
		assets = directoryFS(opts.UIDir)
		mode = "dir"
	} else {
		assets = embeddedUI()
	}
	if assets == nil {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/" || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			if r.Method == http.MethodGet {
				fmt.Fprint(w, "<!doctype html><html><body><h1>Binsight API</h1><p>The web UI is not included in this build.</p></body></html>")
			}
		}), "api-only", nil
	}
	info, err := fs.Stat(assets, "index.html")
	if err != nil {
		return nil, "", fmt.Errorf("UI index: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, "", fmt.Errorf("UI index is not a regular file")
	}
	files := http.FileServer(http.FS(assets))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.NotFound(w, r)
			return
		}
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name == "." || name == "" {
			name = "index.html"
		}
		info, err := fs.Stat(assets, name)
		if err != nil || !info.Mode().IsRegular() {
			if (name == "assets" || strings.HasPrefix(name, "assets/")) || path.Ext(name) != "" {
				http.NotFound(w, r)
				return
			}
			name = "index.html"
		}
		if strings.HasPrefix(name, "assets/") && fingerprintedAsset.MatchString(path.Base(name)) {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		if name == "index.html" {
			data, err := fs.ReadFile(assets, name)
			if err != nil {
				http.Error(w, "UI unavailable", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			if r.Method == http.MethodGet {
				_, _ = w.Write(data)
			}
			return
		}
		files.ServeHTTP(w, r)
	}), mode, nil
}

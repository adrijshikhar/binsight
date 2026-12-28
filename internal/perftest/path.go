// Package perftest provides helpers for opt-in performance benchmarks.
package perftest

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// DBPath checks the disposable copy before store.Open runs migrations on it.
func DBPath() (string, error) {
	root, path := os.Getenv("PERF_ROOT"), os.Getenv("PERF_DB")
	if !filepath.IsAbs(root) || !filepath.IsAbs(path) {
		return "", errors.New("PERF_ROOT and PERF_DB must be absolute scratch paths")
	}
	root, err := filepath.EvalSymlinks(root)
	if err != nil || filepath.Dir(root) == root {
		return "", errors.New("set PERF_ROOT to a dedicated scratch directory")
	}
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !info.Mode().IsRegular() || !ok || stat.Nlink != 1 {
		return "", errors.New("PERF_DB must be a regular file with no other links")
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(root, path)
	if err != nil || rel == "." || !filepath.IsLocal(rel) || strings.Contains(path, "?") {
		return "", errors.New("PERF_DB must be a plain file path inside PERF_ROOT")
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Lstat(path + suffix); !os.IsNotExist(err) {
			return "", fmt.Errorf("expected closed, checkpointed PERF_DB without %s", suffix)
		}
	}
	return path, nil
}

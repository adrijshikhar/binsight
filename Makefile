.PHONY: ui build build-web build-api stage-ui test test-web test-api typecheck-web run dev dev-api dev-web corpus sample clean-data hooks fmt
.DEFAULT_GOAL := ui

# DIR is the binlog directory to serve; defaults to the bundled demo sample so
# `make run` / `make dev` show something immediately. Override for real use:
#   make dev DIR=/path/to/your/binlogs
DIR ?= samples
BINSIGHT_PORT ?= 8080

build-web:
	bun install --cwd web
	bun run --cwd web build

stage-ui: build-web
	rm -rf internal/server/dist
	cp -r web/dist internal/server/dist

ui: stage-ui

build-api:
	go build -ldflags "-X main.version=$(shell git describe --tags --always --dirty 2>/dev/null || echo dev)" -o bin/binsight-api ./cmd/binsight

build: stage-ui
	go build -tags embed_ui -ldflags "-X main.version=$(shell git describe --tags --always --dirty 2>/dev/null || echo dev)" -o bin/binsight ./cmd/binsight

test-api:
	go test ./...

test-web:
	bun run --cwd web test

typecheck-web:
	bun run --cwd web typecheck

test: test-api test-web

run: build
	./bin/binsight serve "$(DIR)"

# dev runs the Go API (:8080) and the Vite dev server (:5173, hot reload)
# together. Open http://localhost:5173 - Vite proxies /api to the Go backend.
# Both processes stop when either exits.
dev:
	@echo "API → :$(BINSIGHT_PORT)   UI (hot reload) → http://localhost:5173"
	@tmp=$$(mktemp -d); \
	  trap 'kill $$api $$web 2>/dev/null; wait $$api $$web 2>/dev/null; rm -rf "$$tmp"' EXIT; \
	  trap 'exit 130' INT TERM; \
	  go build -o "$$tmp/binsight" ./cmd/binsight || exit $$?; \
	  bun install --cwd web || exit $$?; \
	  BINSIGHT_PORT=$(BINSIGHT_PORT) "$$tmp/binsight" serve "$(DIR)" & api=$$!; \
	  VITE_API_TARGET=$${VITE_API_TARGET:-http://127.0.0.1:$(BINSIGHT_PORT)} bun run --no-orphans --cwd web dev & web=$$!; \
	  while kill -0 $$api 2>/dev/null && kill -0 $$web 2>/dev/null; do sleep 1; done; \
	  if kill -0 $$api 2>/dev/null; then wait $$web; else wait $$api; fi

# Individual halves, for running in separate terminals if preferred.
dev-api:
	BINSIGHT_PORT=$(BINSIGHT_PORT) go run ./cmd/binsight serve "$(DIR)"

dev-web:
	bun install --cwd web
	bun run --cwd web dev

# corpus regenerates conformance fixtures (OFFLINE — requires Docker). Not on the
# `go test` path. `make corpus` does the whole matrix; `make corpus VERSION=8.0`
# does one version. See tools/gen-corpus and the version-testing spec.
VERSION ?=
corpus:
	go run ./tools/gen-corpus $(if $(VERSION),-version $(VERSION),)

# sample regenerates the demo binlog in samples/ from samples/demo-workload.sql
# (OFFLINE — Docker).
sample:
	go run ./tools/gen-corpus -sample samples/mysql-bin.000001 -sample-sql samples/demo-workload.sql

# hooks installs the repo's git hooks (pre-commit: gofmt + Prettier). Run once
# per clone. core.hooksPath is local config, so it is not applied automatically.
hooks:
	git config core.hooksPath .githooks
	@echo "git hooks installed (core.hooksPath=.githooks)"

# fmt formats everything the pre-commit hook checks: Go via gofmt, web via Prettier.
fmt:
	gofmt -w $$(git ls-files '*.go')
	bun run --cwd web format

# clean-data wipes the persisted index so stale/old files stop showing in the
# viewer. Honors BINSIGHT_DATA_DIR; defaults to ~/.binsight.
clean-data:
	rm -rf "$${BINSIGHT_DATA_DIR:-$$HOME/.binsight}"
	@echo "cleared index data dir"

# website targets
website-dev:
	bun install --cwd website
	bun run --cwd website dev

website-build:
	bun install --cwd website
	bun run --cwd website build


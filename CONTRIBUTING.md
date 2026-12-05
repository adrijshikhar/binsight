# Contributing

Thanks for taking a look. binsight is a personal project, so please **open an
issue before starting anything substantial** — it may already be planned,
deliberately out of scope, or harder than it looks (binlog parsing usually is).

Small fixes, docs, and tests: just send a PR.

## Setup

You need **Go 1.26.7+**, **[bun](https://bun.sh)** for the web UI, and **Docker**
for the version-matrix fixtures.

From the repository root:

```sh
make build     # build and stage the UI, then build bin/binsight with embedded assets
make build-api # build bin/binsight-api with the API and informational landing page
```

A bare `go build` or `go install` is also tagless and does not require UI assets.
Use `--ui-dir` to serve an external built UI, or use `make build` for the
packaged UI. `make ui` remains an alias for building and staging the UI.

## Running it

```sh
export BINSIGHT_DATA_DIR=$(mktemp -d)   # isolate development data
make dev DIR=samples              # Go API on :8080 + Vite hot reload on :5173
```

Vite proxies `/api` to `http://127.0.0.1:8080` by default, including SSE.
Set `VITE_API_TARGET` when the API listens elsewhere. For a direct cross-origin
frontend connection instead, set `VITE_API_BASE` when starting Vite and allow
its exact origin on the API. For example, in separate terminals from the
repository root:

```sh
BINSIGHT_DEV_CORS_ORIGINS=http://127.0.0.1:5173 make dev-api DIR=samples
VITE_API_BASE=http://127.0.0.1:8080 make dev-web
```

Open `http://127.0.0.1:5173` for that example. `BINSIGHT_DEV_CORS_ORIGINS`
accepts a comma-separated list of exact HTTP or HTTPS origins, including ports;
it rejects wildcards. Leave `VITE_API_BASE` unset to use the default proxy.

`make sample` generates a synthetic demo binlog (needs Docker).

## Tests

```sh
go test -race ./...        # always use -race
make test-web              # web tests
make typecheck-web         # web typecheck
```

CI runs the Go suite and the web tests; both must pass before a PR can merge.

**Conformance fixtures.** `internal/testdata/corpus/` holds authentic binlogs
from MySQL 5.5–8.4 and MariaDB 10.6/11.4, with golden snapshots. If a decode
change alters output, regenerate with:

```sh
go test ./internal/conformance/ -run L3 -update
```

Inspect that diff carefully — a golden change means decoder output moved, which
is sometimes the fix and sometimes the bug.

**Timezone.** Goldens must be timezone-independent. If a test passes only in your
local zone, that's a bug — see gotcha #6 in `CLAUDE.md`.

## Before you push

`make fmt` runs gofmt and Prettier. `make hooks` installs a pre-commit hook that
does it for you.

## Things worth knowing

`CLAUDE.md` documents the binlog-format traps this project has already hit —
the uint32 `end_log_pos` wrap on files over 4 GiB, MariaDB's `ANNOTATE_ROWS`
handling, TIMESTAMP timezone rendering, and the committed-boundary invariant that
resume depends on. **Read it before changing anything about positions, resume, or
decoded values.** Every entry in that file cost somebody a debugging session.

## Commits

Conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
Explain *why* in the body when it isn't obvious.

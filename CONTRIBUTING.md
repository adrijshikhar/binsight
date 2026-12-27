# Contributing to Binsight

Small fixes, documentation changes, and tests are welcome as pull requests. For larger changes, open an issue first so we can agree on scope.

## Run the workbench

Install the Go toolchain listed in [go.mod](go.mod) and [Bun](https://bun.sh). Run the commands below from the repository root.

```sh
export BINSIGHT_DATA_DIR="$(mktemp -d)"
make dev DIR=samples
```

Open [Vite on port 5173](http://127.0.0.1:5173). It forwards `/api` to the Go server on port 8080. Use `BINSIGHT_PORT=8081 make dev DIR=samples` if 8080 is busy. Keep the temporary data directory separate from any index you use for real investigations.

| Task | Command |
| --- | --- |
| Run the packaged UI | `make run DIR=samples` |
| Build the release-style binary | `make build` |
| Build only the API without web assets | `make build-api` |
| Run that API | `bin/binsight-api serve --api-only samples` |
| Serve a separate frontend build | `bin/binsight serve --ui-dir web/dist samples` |

For a different proxy destination set `VITE_API_TARGET`. For a direct browser connection set `VITE_API_BASE` to the API origin and set `BINSIGHT_DEV_CORS_ORIGINS` on the server to the exact trusted frontend origin, including scheme and port. Prefer the default proxy for local work.

`VITE_API_BASE` applies to the dev server and standalone builds made with `bun run --cwd web build`. The embedded UI built by `make ui` or Docker always uses the server that serves the page.

## Test a change

```sh
make ui
go test -race ./...
bun run --cwd web test
bun run --cwd web build
```

Use Bun for the frontend and keep `web/bun.lock` in sync. Go embeds `internal/server/dist` for normal builds and `go install`. After a UI change, run `make ui` and include the generated HTML and corresponding assets together. Test both themes and densities with the [sample investigation](docs/investigating.md).

`make fmt` runs gofmt and Prettier. `make hooks` installs a pre-commit formatting check. Use conventional commit subjects such as `fix: preserve the selected event after re-indexing` and explain why the behavior changed.

## Work on decoding

The scanner finds binlogs, the decoder reads events, and the indexer stores metadata in SQLite. The HTTP API serves that index and reads the original file for detailed evidence. See [the adapter architecture](docs/pluggable-architecture.html) and [adapter interfaces](internal/adapter/).

Use physical byte offsets. The 32-bit `end_log_pos` wraps at 4 GiB. Preserve MariaDB `ANNOTATE_ROWS` handling and resume only at committed boundaries. Keep timestamp snapshots in UTC.

The [conformance corpus](internal/testdata/corpus/) includes MySQL 5.5, 5.6, 5.7, 8.0, and 8.4, plus MariaDB 10.6 and 11.4. For an intentional decoder output change, regenerate the golden snapshots and review each difference.

```sh
go test ./internal/conformance/ -run L3 -update
```

Docker is needed to regenerate the corpus with `make corpus` or the [larger demo workload](samples/README.md) with `make sample`. The two small sample files work without Docker.

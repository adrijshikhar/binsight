# Configuring Binsight

[Back to Binsight](../README.md) · [Replication streaming](streaming.md)

## Choose the files and interface

Use `binsight serve [options] [directory-or-file]`. Put options before the path. A directory's `.index` file determines the files to scan when present. Otherwise Binsight checks the file headers. Pass a single file to inspect it directly.

| Command | Result |
| --- | --- |
| `binsight serve samples` | Open the bundled UI with the sample files |
| `binsight serve --port 8081 --data-dir ./local-index samples` | Use a separate port and index |
| `binsight serve --api-only samples` | Serve the API and event stream without the UI |
| `binsight serve --ui-dir web/dist samples` | Serve a trusted local frontend build |

Check `/api/health` on the running server for the version and UI mode. The examples describe the current source tree. Older [releases](https://github.com/adrijshikhar/binsight/releases) may have fewer options.

## Startup settings

Explicit command-line options take precedence over environment variables, which override saved settings and defaults. Choose the data directory first. It determines which database Binsight opens.

| Variable | Local default | Purpose |
| --- | --- | --- |
| `BINSIGHT_BIND` | `127.0.0.1` | Listen address, also set by `--bind` |
| `BINSIGHT_PORT` | `8080` | HTTP port, also set by `--port` |
| `BINSIGHT_DATA_DIR` | `~/.binsight` | SQLite index, settings, and spool, also set by `--data-dir` |
| `BINSIGHT_WATCH_DIR` | Current directory | Scan target when you omit the path |
| `BINSIGHT_WATCH` | `false` | Watch the filesystem for changes |
| `BINSIGHT_MYSQLBINLOG_PATH` | `mysqlbinlog` | Executable for the optional native decoder |
| `BINSIGHT_EXEC_ADAPTERS` | Unset | JSON array of trusted decoder commands and capabilities |
| `BINSIGHT_DEV_CORS_ORIGINS` | Unset | Comma-separated frontend origins for [development](../CONTRIBUTING.md) |

The Docker image uses `/data` for input and `/var/lib/binsight` for state. It listens on all interfaces inside the container. [Publish its port on loopback](installation.md#docker) because the API has no login and can return decoded row values.

## While investigating

- **Watch** controls how Binsight discovers local file changes. **Live** in Events follows new indexed events. Neither setting starts remote replication.
- **Settings > Adapters & roles** controls which decoders index files, fetch details, and compare results. A new default applies to new files. Use **Re-index** to rebuild an existing file. If another decoder is already rebuilding it, wait and retry.
- **Settings > Display** controls density, theme, timezone, and page size. **Settings > Anomalies** sets [detection thresholds](investigating.md#start-with-a-finding).

Keep the source files available. Binsight reads them again for details and hex inspection. Treat the index as sensitive because it contains metadata, SQL summaries, and saved settings.

# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0](https://github.com/adrijshikhar/binsight/compare/v0.3.0...v0.4.0) (2027-01-01)


### Features

* investigate binlog activity with pinned dashboards and guarded evidence ([#57](https://github.com/adrijshikhar/binsight/issues/57)) ([cc23ae4](https://github.com/adrijshikhar/binsight/commit/cc23ae4a16860f2c8a8ff0cee3cda37d8b230e7d))


### Bug Fixes

* **release:** audit the generated Homebrew cask and support isolated retries ([#53](https://github.com/adrijshikhar/binsight/issues/53)) ([64e3fb6](https://github.com/adrijshikhar/binsight/commit/64e3fb683227047aad99143e319c1f02f2ff48cd))

## [0.3.0](https://github.com/adrijshikhar/binsight/compare/v0.2.1...v0.3.0) (2026-12-28)


### Features

* redesign the desktop binlog investigation workbench ([#47](https://github.com/adrijshikhar/binsight/issues/47)) ([6097be3](https://github.com/adrijshikhar/binsight/commit/6097be3c946c27add8eddd69333286aeb1f25d6d))
* support separate API and UI builds and refresh investigation views ([#48](https://github.com/adrijshikhar/binsight/issues/48)) ([cf7773f](https://github.com/adrijshikhar/binsight/commit/cf7773fcab96ebf63c6f5cd70327de5233572792))
* **website:** explore binlog events in the hero and refresh navigation ([#52](https://github.com/adrijshikhar/binsight/issues/52)) ([ab5b172](https://github.com/adrijshikhar/binsight/commit/ab5b172e785f86d0fce13a52e3b24e86bc32c415))


### Bug Fixes

* recover missed index updates and protect transaction and SQL evidence ([#49](https://github.com/adrijshikhar/binsight/issues/49)) ([ea166ad](https://github.com/adrijshikhar/binsight/commit/ea166add08c619d7385017b13f872c45f1092a63))
* **security:** resolve dependabot vulnerabilities in vitess, astro, and vite ([#34](https://github.com/adrijshikhar/binsight/issues/34)) ([0285949](https://github.com/adrijshikhar/binsight/commit/02859495b420b0990f2baa49275f4a90ed90b8ea))
* **web:** smooth sidebar and inspector transitions and stabilize loading states ([#50](https://github.com/adrijshikhar/binsight/issues/50)) ([c78b75b](https://github.com/adrijshikhar/binsight/commit/c78b75b450dd28f6ac2a7b5ae8af01181ba90ee7))

## [0.2.1](https://github.com/adrijshikhar/binsight/compare/v0.2.0...v0.2.1) (2026-09-12)


### Performance Improvements

* optimize binlog event conversion and SQLite WAL indexing ([#13](https://github.com/adrijshikhar/binsight/issues/13)) ([58fea9e](https://github.com/adrijshikhar/binsight/commit/58fea9e48ba64f09b30ffdf58074106fa97b1b0b))

## [0.2.0] - 2026-09-11

### Changed

- **Breaking:** Environment variables renamed from `BV_*` to `BINSIGHT_*`
  (`BINSIGHT_PORT`, `BINSIGHT_BIND`, `BINSIGHT_DATA_DIR`, `BINSIGHT_WATCH_DIR`,
  `BINSIGHT_WATCH`, `BINSIGHT_MYSQLBINLOG_PATH`, `BINSIGHT_STREAM_*`,
  `BINSIGHT_EXEC_ADAPTERS`, `BINSIGHT_E2E_DOCKER`).
- **Breaking:** Default data directory moved from `/var/lib/binlog-viewer` to
  `/var/lib/binsight` (local dev fallback moved from `~/.binlog-viewer` to
  `~/.binsight`).
- Frontend upgraded to Mantine v9 and React 19.
- Dockerfile frontend stage switched from npm to bun for toolchain consistency.

### Added

- Contributor Covenant Code of Conduct (`CODE_OF_CONDUCT.md`).
- Race detector enabled in CI workflow (`go test -race`).

## [0.1.1] - 2026-08-01

### Fixed

- Homebrew on macOS: the installed binary was killed on first run (exit 137).
  The binaries are not notarized, so Homebrew's download carried
  `com.apple.quarantine` and Gatekeeper blocked it. The cask now strips the
  attribute on install.
- `go install` reported `dev` instead of the version. `go install` cannot pass
  ldflags, so the version now falls back to the module version from the build
  info.

## [0.1.0] - 2026-08-01

First public release of **binsight**.

### Added

- Read-only MySQL/MariaDB binlog viewer and analyzer; directory scan into a
  SQLite index.
- Views: Events, Transactions, Tables, Overview metrics, Anomalies, Schema.
  Drawer: Rows, Diff, Hex, JSON.
- Pluggable decode adapters (go-mysql, with mysqlbinlog as a cross-check oracle).
- Anomaly detection engine.
- DDL → schema parsing with cascade-risk detection.
- Live tail (fsnotify + SSE) and incremental append-index with true-seek resume.
- Remote streaming: mirror a server's binlogs as a replica.
- Mantine v8 UI, light/dark.

### Fixed

- Files >4 GiB: positions no longer break on the uint32 `end_log_pos` wrap.
- TIMESTAMP columns decode in UTC, so output no longer varies by host timezone.

### Security

- Refuse cross-origin and non-loopback requests (DNS rebinding, CSRF). Host
  check is skipped when `BV_BIND` is set.
- `GET /api/settings` no longer returns the stored replication password.

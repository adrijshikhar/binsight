[![Binsight, a MySQL and MariaDB binlog inspector](docs/assets/logo.svg)](https://binsight.adrijshikhar.dev)

[![Release](https://img.shields.io/github/v/release/adrijshikhar/binsight)](https://github.com/adrijshikhar/binsight/releases/latest)
[![CI](https://github.com/adrijshikhar/binsight/actions/workflows/ci.yml/badge.svg)](https://github.com/adrijshikhar/binsight/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Find the transaction that changed a row.** Binsight opens MySQL and MariaDB binary logs in a local browser. Search SQL, compare before and after values, and inspect the bytes at an exact file position. You can work from a local file without a running database.

![Event 4791 in transaction 8, showing dec_num changing from NULL to "0.0000"](docs/screenshots/events-dark.png)

## Quickstart

With Go installed, run this command from the repository root to try the workbench with the included sample logs.

```sh
go run ./cmd/binsight serve samples
```

Open [127.0.0.1:8080](http://127.0.0.1:8080), select **mysql-8.0-full-metadata.binlog**, then open **Events** and jump to position **4791**. The **Details** tab shows what changed in row 11.

Already have binlogs? [Install Binsight](docs/installation.md) and run `binsight serve /path/to/binlogs`. Binsight reads the originals and keeps its index in `~/.binsight`. Keep the unauthenticated viewer on loopback.

## Guides

| I want to… | Read |
| --- | --- |
| Install a binary, use Docker, or build from source | [Installation](docs/installation.md) |
| Investigate an anomaly, compare decoders, or inspect raw bytes | [Investigating a binlog](docs/investigating.md) |
| Change the port, data directory, or UI mode | [Configuration](docs/configuration.md) |
| Follow a remote MySQL or MariaDB source | [Replication streaming](docs/streaming.md) |
| Develop, test, or extend Binsight | [Contributing](CONTRIBUTING.md) |

[Website](https://binsight.adrijshikhar.dev) · [Releases](https://github.com/adrijshikhar/binsight/releases) · [Security](SECURITY.md) · [MIT license](LICENSE)

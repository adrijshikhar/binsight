# Sample binlogs

Run `go run ./cmd/binsight serve samples` from the repository root and open the printed address. The two small files are included in this checkout.

| Sample | What to try |
| --- | --- |
| [MySQL 8.0 with full metadata](mysql-8.0-full-metadata.binlog) | Follow the [investigation walkthrough](../docs/investigating.md). Jump to 4791 to inspect a row update or 5212 to compare SQL decoders. |
| [MySQL 5.5 without GTIDs](mysql-5.5-nogtid.binlog) | Open Grouped mode in Events. Transactions use per-file ordinals even when the log has no GTIDs. |

## Generate a larger workload

With Docker running, use `make sample` from the repository root to generate `samples/mysql-bin.000001` from [demo-workload.sql](demo-workload.sql). The workload covers orders, customers, products, schema changes, bulk writes, and a long transaction.

To keep your normal settings and index separate, run `BINSIGHT_DATA_DIR="$(mktemp -d)" go run ./cmd/binsight serve samples`.

For decoder tests, use the separate [conformance fixtures](../internal/testdata/corpus/) described in [Contributing](../CONTRIBUTING.md).

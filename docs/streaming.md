# Following a replication source

[Back to Binsight](../README.md) · [Configuration](configuration.md)

For a file you already have, use `binsight serve /path/to/file`. Remote streaming is optional. It connects to one source over the MySQL replication protocol and writes local binlog copies into the data directory's `spool/` folder.

## Before connecting

- Use a dedicated account with replication privileges and permission to read binary log status. Restrict it to the host running Binsight. Use a unique replica server ID.
- Keep the viewer on loopback and use a trusted network or protected tunnel to the source. The viewer has no authentication.
- Use a private data directory per source. Spool files contain row data. **Saving settings can store the replication password in plaintext in the local SQLite database**, even when a password came from the environment.

## Connect

Open **Settings > Remote streaming**, enter the connection details and save. Alternatively, supply `BINSIGHT_STREAM_PASSWORD` through your environment and start Binsight with a local directory to scan alongside the spool.

```sh
BINSIGHT_STREAM_ENABLED=true \
BINSIGHT_STREAM_HOST=mysql.internal \
BINSIGHT_STREAM_USER=binsight \
BINSIGHT_STREAM_SERVER_ID=51789 \
binsight serve /path/to/binlogs
```

The first connection starts at the beginning of the source's current binlog. Reconnects use GTID information when available or a file position at a transaction boundary. Check the source connection in Remote streaming. The sidebar's **Index updates connected** status describes the browser connection to Binsight.

## Reference

| Variable | Default | Purpose |
| --- | --- | --- |
| `BINSIGHT_STREAM_ENABLED` | `false` | Start the replication client |
| `BINSIGHT_STREAM_HOST` | Unset | Source hostname |
| `BINSIGHT_STREAM_PORT` | `3306` | Source port |
| `BINSIGHT_STREAM_USER` | Unset | Replication account |
| `BINSIGHT_STREAM_PASSWORD` | Unset | Account password |
| `BINSIGHT_STREAM_FLAVOR` | `mysql` | `mysql` or `mariadb` |
| `BINSIGHT_STREAM_SERVER_ID` | `51789` | Unique replica ID |
| `BINSIGHT_STREAM_MAX_SPOOL_BYTES` | `2147483648` | Target retention size of 2 GiB |

Binsight prunes the oldest spool files first and retains the newest file even when it exceeds the target. Allow space for that file and the SQLite index.

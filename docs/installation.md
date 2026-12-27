# Installing Binsight

[Back to Binsight](../README.md) · [Configuration](configuration.md)

## Choose a build

- **Current source** matches the screenshots in this repository. Run `go install github.com/adrijshikhar/binsight/cmd/binsight@main` with the Go version specified in [go.mod](../go.mod) or newer. The binary includes the browser UI.
- **Published releases** may lag behind `main`. Download a [release archive and checksums](https://github.com/adrijshikhar/binsight/releases/latest) for macOS or Linux on arm64 or amd64. Extract `binsight` into a directory on your `PATH`.
- **Homebrew on macOS** uses `brew install --cask adrijshikhar/tap/binsight`.

The [shell installer](../install.sh) verifies the release checksum and installs to `~/.local/bin` by default. Review the script before running it.

```sh
curl -fsSLo install-binsight.sh https://raw.githubusercontent.com/adrijshikhar/binsight/main/install.sh
sh install-binsight.sh
```

Set `BINSIGHT_VERSION` to a release tag to pin a version, `BINSIGHT_INSTALL_DIR` to choose another directory, or `BINSIGHT_NO_MODIFY_PATH=1` to leave shell startup files alone.

## Try the samples

From the repository root, run `binsight serve samples`. Alternatively, download the small [MySQL 8.0 sample](https://raw.githubusercontent.com/adrijshikhar/binsight/main/samples/mysql-8.0-full-metadata.binlog) and pass its path directly to `binsight serve`.

Open [127.0.0.1:8080](http://127.0.0.1:8080) and follow the [investigation walkthrough](investigating.md). If that port is busy, choose a free port and open the address printed by the server.

![Running BINSIGHT_PORT=8081 binsight serve samples and receiving the local URL](screenshots/quickstart.gif)

To compare the native decoder with the built-in Go decoder, install `mysqlbinlog` and put it on `PATH` before starting Binsight. You can also set `BINSIGHT_MYSQLBINLOG_PATH` to its full path.

## Docker

Replace `/path/to/binlogs` with an absolute directory. The source mount is read-only. The named volume keeps the index, saved settings, and any streamed files across restarts.

```sh
docker run --rm -p 127.0.0.1:8080:8080 \
  -v /path/to/binlogs:/data:ro \
  -v binsight-state:/var/lib/binsight \
  ghcr.io/adrijshikhar/binsight:latest serve /data
```

For a local image, build with `docker build -t binsight .` and use `binsight` in place of the registry image above.

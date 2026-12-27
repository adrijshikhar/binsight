#!/usr/bin/env python3
"""Check the UI served by a packaged binary or Docker image."""
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import urllib.parse
import uuid
from pathlib import Path

kind, artifact = sys.argv[1:3]
expected_version = sys.argv[3] if len(sys.argv) > 3 else None
if kind not in ("binary", "docker"):
    raise SystemExit("usage: smoke-artifact.py binary PATH | docker IMAGE")

with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]

with tempfile.TemporaryDirectory() as temp:
    if kind == "binary":
        executable = str(Path(artifact).resolve())
        version_cmd = [executable, "version"]
        command = [executable, "serve", "--bind", "127.0.0.1", "--port", str(port), "--data-dir", temp, temp]
    else:
        container = "binsight-smoke-" + uuid.uuid4().hex
        version_cmd = ["docker", "run", "--rm", artifact, "version"]
        command = ["docker", "run", "--rm", "--name", container, "-p", f"127.0.0.1:{port}:8080", "-v", f"{temp}:/var/lib/binsight", artifact]
    version = subprocess.check_output(version_cmd, text=True).strip().removeprefix("binsight ")
    if expected_version:
        assert version == expected_version, (version, expected_version)
    env = {k: v for k, v in os.environ.items() if not k.startswith("BINSIGHT_")}
    log = open(Path(temp) / "server.log", "w+")
    process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, env=env)
    try:
        base = f"http://127.0.0.1:{port}"
        for attempt in range(100):
            try:
                with urllib.request.urlopen(base + "/api/health", timeout=1) as response:
                    assert response.status == 200 and response.headers.get_content_type() == "application/json"
                    health = json.load(response)
                break
            except (OSError, urllib.error.URLError):
                if process.poll() is not None or attempt == 99:
                    log.flush()
                    log.seek(0)
                    raise RuntimeError("server failed to start: " + log.read())
                time.sleep(0.2)
        assert health == {**health, "status": "ok", "version": version, "ui_mode": "embedded"}, health
        with urllib.request.urlopen(base + "/", timeout=5) as response:
            assert response.url == base + "/"
            assert response.status == 200 and response.headers.get_content_type() == "text/html"
            html = response.read().decode()
        for extension, mime in (("js", ("text/javascript", "application/javascript")), ("css", ("text/css",))):
            match = re.search(r'''(?:src|href)=["']([^"']+\.''' + extension + r''')["']''', html)
            assert match, f"missing {extension} reference in index"
            asset = urllib.parse.urljoin(base, match.group(1))
            assert urllib.parse.urlsplit(asset).netloc == urllib.parse.urlsplit(base).netloc
            with urllib.request.urlopen(asset, timeout=5) as response:
                assert response.url == asset
                body = response.read().strip()
                assert response.status == 200 and response.headers.get_content_type() in mime
                assert body and not body.lower().startswith((b"<!doctype html", b"<html")), match.group(1)
        print(f"{kind}: embedded UI and health verified ({version})")
    finally:
        if kind == "docker":
            subprocess.run(["docker", "rm", "-f", container], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        log.close()

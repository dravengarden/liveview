"""The LiveView server and what it needs, on loopback, for one gate call."""
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request

import library
import netlib

HERE = os.path.dirname(os.path.abspath(__file__))
ORIGIN_PORT = 4160  # the address a LiveView build uses when none is configured
SERVER_PORT = 4161
STORE_PORT = 4162
POSTGRES_PORT = 4163
SILENT = {"stdin": subprocess.DEVNULL}


def wait_for(check, seconds, what):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.1)
    raise RuntimeError(f"{what} did not become ready in {seconds} s")


def listening(port):
    with socket.socket() as probe:
        probe.settimeout(0.5)
        return probe.connect_ex(("127.0.0.1", port)) == 0


class Backend:
    def __init__(self, root, server, postgres_bin, log_dir, children):
        """`children` is the gate's process registry; it is stopped on SIGTERM."""
        self.root = str(root)
        self.server_binary = str(server)
        self.postgres_bin = str(postgres_bin)
        self.log_dir = str(log_dir)
        self.children = children
        self.store = None
        self.origin = None
        self.server = None
        self.postgres = None
        os.makedirs(self.root, exist_ok=True)
        self.library = os.path.join(self.root, "library")
        self.data = os.path.join(self.root, "postgres")
        self.url = f"postgres://liveview@127.0.0.1:{POSTGRES_PORT}/postgres"

    def environment(self):
        bin_dir = os.path.join(self.root, "bin")
        os.makedirs(bin_dir, exist_ok=True)
        for name in ("tts", "ffmpeg"):
            path = os.path.join(bin_dir, name)
            with open(path, "w", encoding="utf-8") as out:
                out.write(
                    f'#!/bin/sh\nexec "{sys.executable}" -BSE '
                    f'"{os.path.join(HERE, "shims.py")}" {name} "$@"\n'
                )
            os.chmod(path, 0o755)
        environment = dict(os.environ)
        environment.update(
            PATH=f"{bin_dir}:{environment.get('PATH', '/usr/bin:/bin')}",
            DATABASE_URL=self.url,
            LIVEVIEW_S3_ENDPOINT=f"http://127.0.0.1:{STORE_PORT}",
            LIVEVIEW_S3_BUCKET="liveview",
            LIVEVIEW_S3_ACCESS_KEY="gate",
            LIVEVIEW_S3_SECRET_KEY="gate",
            LIVEVIEW_EDGE_TTS_CMD=os.path.join(bin_dir, "tts"),
        )
        for name in ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"):
            environment.pop(name, None)
        return environment

    def log(self, name):
        return open(os.path.join(self.log_dir, name), "ab")  # noqa: SIM115

    def start_postgres(self):
        ready = os.path.join(self.data, "gate-ready")
        if not os.path.exists(ready):
            shutil.rmtree(self.data, ignore_errors=True)
            subprocess.run(
                [
                    os.path.join(self.postgres_bin, "initdb"),
                    "-D", self.data, "-U", "liveview", "-A", "trust",
                    "-E", "UTF8", "--no-locale", "--no-sync",
                ],
                check=True, stdout=self.log("postgres.log"),
                stderr=subprocess.STDOUT, **SILENT,
            )  # fmt: skip
            open(ready, "w").close()
        self.postgres = self.children.start(
            [
                os.path.join(self.postgres_bin, "postgres"),
                "-D", self.data, "-p", str(POSTGRES_PORT),
                "-c", "listen_addresses=127.0.0.1",
                "-c", "unix_socket_directories=",
                "-c", "fsync=off",
            ],
            stdout=self.log("postgres.log"),
            stop=signal.SIGINT,  # fast shutdown
        )  # fmt: skip
        wait_for(lambda: self.query("select 1") == "1", 30, "PostgreSQL")

    def query(self, sql):
        result = subprocess.run(
            [os.path.join(self.postgres_bin, "psql"), self.url, "-qtAc", sql],
            capture_output=True, text=True, **SILENT,
        )  # fmt: skip
        return result.stdout.strip() if result.returncode == 0 else None

    def start(self):
        if listening(ORIGIN_PORT) or listening(SERVER_PORT):
            raise RuntimeError("another process uses the gate's loopback ports")
        self.start_postgres()
        self.store = netlib.ObjectStore(os.path.join(self.root, "objects"), STORE_PORT)
        self.server = self.children.start(
            [self.server_binary, "--host", "127.0.0.1", "--port", str(SERVER_PORT)],
            stdout=self.log("server.log"), env=self.environment(),
        )  # fmt: skip
        wait_for(lambda: listening(SERVER_PORT), 60, "the LiveView server")
        self.origin = netlib.Origin(ORIGIN_PORT, SERVER_PORT)

    def sync(self, *arguments):
        """Publish the library, as a content deploy does."""
        subprocess.run(
            [
                self.server_binary, "sync",
                "--config", os.path.join(self.library, "liveview.toml"), *arguments,
            ],
            check=True, stdout=self.log("sync.log"), stderr=subprocess.STDOUT,
            env=self.environment(), **SILENT,
        )  # fmt: skip

    def get(self, path):
        with urllib.request.urlopen(
            f"http://127.0.0.1:{SERVER_PORT}{path}", timeout=240
        ) as answer:
            return answer.read()

    def prepare_library(self):
        """Generate and publish the library, and wait for its narration."""
        if not os.path.exists(os.path.join(self.library, "ready")):
            shutil.rmtree(self.library, ignore_errors=True)
            library.generate(self.library)
            open(os.path.join(self.library, "ready"), "w").close()
        self.sync()
        # Load runs changed some books, and the shelf shows changed books
        # first. Give every call the same order as the first one.
        self.query("update books set created_at = 1, updated_at = 1")
        self.sync()
        deadline = time.monotonic() + 240
        while time.monotonic() < deadline:
            done, wanted = self.narrated()
            if wanted and done == wanted:
                break
            time.sleep(1)
        else:
            raise RuntimeError("the library's narration was not produced")
        # The long chapter is read aloud on demand; have its audio ready.
        self.get(f"/api/audio?path={library.LONG_BOOK}/01-chapter.md&rendition=text&lang=en")

    def narrated(self):
        """(finished, all) audio chapters."""
        rows = self.query(
            "select count(*) filter (where status = 'done'), count(*) from audio_tasks"
        )
        return tuple(int(n) for n in rows.split("|")) if rows else (0, 0)

    def forget_reader(self):
        """Drop what readers stored on the server, before each measured run."""
        self.query("truncate settings; truncate progress")

    def books(self):
        return json.loads(self.get("/api/books"))

    def stop(self):
        if self.origin:
            self.origin.stop()
        for child in (self.server, self.postgres):
            if child:
                self.children.stop(child)
        if self.store:
            self.store.close()

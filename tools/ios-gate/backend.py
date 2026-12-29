"""The LiveView server and what it needs, on loopback, for one gate call."""
import contextlib
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.request

import library
import netlib

HERE = os.path.dirname(os.path.abspath(__file__))
ORIGIN_PORT = 4160  # the address a LiveView build uses when none is configured
SERVER_PORT = 4161
SQLITE = (3, 37)  # the first that reads the STRICT tables of the store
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
    def __init__(self, root, server, log_dir, children):
        """`children` is the gate's process registry; it is stopped on SIGTERM."""
        self.root = str(root)
        self.server_binary = str(server)
        self.log_dir = str(log_dir)
        self.children = children
        self.origin = None
        self.server = None
        os.makedirs(self.root, exist_ok=True)
        self.bin = os.path.join(self.root, "bin")
        self.library = os.path.join(self.root, "library")
        self.store = os.path.join(self.root, "store")
        self.database = os.path.join(self.store, "liveview.db")

    def write_shims(self):
        """Only before the server starts: it may run them at any time after that."""
        os.makedirs(self.bin, exist_ok=True)
        for name in ("tts", "ffmpeg"):
            path = os.path.join(self.bin, name)
            with open(path, "w", encoding="utf-8") as out:
                out.write(
                    f'#!/bin/sh\nexec "{sys.executable}" -BSE '
                    f'"{os.path.join(HERE, "shims.py")}" {name} "$@"\n'
                )
            os.chmod(path, 0o755)

    def environment(self):
        environment = dict(os.environ)
        environment.update(
            PATH=f"{self.bin}:{environment.get('PATH', '/usr/bin:/bin')}",
            LIVEVIEW_STORE_DIR=self.store,
            LIVEVIEW_EDGE_TTS_CMD=os.path.join(self.bin, "tts"),
        )
        for name in ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"):
            environment.pop(name, None)
        return environment

    def log(self, name):
        return open(os.path.join(self.log_dir, name), "ab")  # noqa: SIM115

    def query(self, sql):
        """Run one statement on the server's database; returns its rows."""
        with contextlib.closing(sqlite3.connect(self.database, timeout=30)) as database:
            with database:  # commits
                return database.execute(sql).fetchall()

    def start(self):
        if listening(ORIGIN_PORT) or listening(SERVER_PORT):
            raise RuntimeError("another process uses the gate's loopback ports")
        self.write_shims()
        with self.log("server.log") as log:
            self.server = self.children.start(
                [self.server_binary, "--host", "127.0.0.1", "--port", str(SERVER_PORT)],
                stdout=log, env=self.environment(),
            )  # fmt: skip
        wait_for(lambda: listening(SERVER_PORT), 60, "the LiveView server")
        self.origin = netlib.Origin(ORIGIN_PORT, SERVER_PORT)

    def sync(self, *arguments):
        """Publish the library, as a content deploy does."""
        with self.log("sync.log") as log:
            subprocess.run(
                [
                    self.server_binary, "sync",
                    "--config", os.path.join(self.library, "liveview.toml"), *arguments,
                ],
                check=True, stdout=log, stderr=subprocess.STDOUT,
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
        self.same_order()
        self.sync()
        deadline = time.monotonic() + 240
        while time.monotonic() < deadline:
            done, wanted = self.narrated()
            if wanted and done == wanted:
                break
            time.sleep(1)
        else:
            raise RuntimeError("the library's narration was not produced")

    def same_order(self):
        """Load runs changed some books, and the shelf shows changed books first.
        Give every call the same order as the first one."""
        self.query("update books set created_at = 1, updated_at = 1")

    def narrated(self):
        """(finished, all) chapters of the books whose audio is on."""
        return self.query(
            "select total(c.audio_hash is not null), count(*) from chapters c"
            " join books b on b.slug = c.book_slug"
            " where b.audio_on = 1 and c.speech_hash is not null"
        )[0]

    def forget_reader(self):
        """Drop what readers stored on the server, before each measured run."""
        self.query("delete from settings")
        self.query("delete from progress")

    def books(self):
        return json.loads(self.get("/api/books"))

    def stop(self):
        if self.origin:
            self.origin.stop()
        if self.server:
            self.children.stop(self.server)

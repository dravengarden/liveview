"""The app's origin, on loopback.

`Origin` is the address baked into the app: it relays to the LiveView server,
serves the web bundle under test the way a deployed server serves an app update,
and can be throttled, cut off, or stopped to test the reader's offline behaviour.
"""
import json
import os
import re
import socket
import threading
import time
from urllib.parse import unquote, urlsplit


class Bundle:
    """One built web app, addressed the way the server's OTA routes do."""

    def __init__(self, directory):
        self.directory = str(directory)
        with open(os.path.join(self.directory, "index.html"), encoding="utf-8") as page:
            self.version = re.search(r"index-[A-Za-z0-9._-]+?\.js", page.read()).group(0)
        self.files = sorted(
            name
            for name in os.listdir(self.directory)
            if os.path.isfile(os.path.join(self.directory, name))
        )


KINDS = {
    ".js": "text/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff2": "font/woff2",
}


class Origin:
    """The one address the app knows. See the module description."""

    def __init__(self, port, upstream):
        self.port = port
        self.upstream = upstream
        self.bundle = None
        self.rate = 0  # bytes per second for synchronized content; 0 = no limit
        self.progress_delay = 0  # seconds until a read of reading positions is answered
        self.cut_after = None  # stop the server after this many bundle files
        self.bundle_files = []
        self.requests = []
        self.lock = threading.Lock()
        self.next_send = 0.0
        self.connections = set()
        self.listener = None
        self.start()

    def start(self):
        if self.listener:
            return
        listener = socket.socket()
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", self.port))
        listener.listen(256)
        self.listener = listener
        threading.Thread(target=self.accept, args=(listener,), daemon=True).start()

    def stop(self):
        """Refuse new connections and drop open ones, like a stopped server."""
        listener, self.listener = self.listener, None
        if listener:
            try:
                listener.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            listener.close()
        with self.lock:
            open_now = list(self.connections)
        for connection in open_now:
            hang_up(connection)

    def accept(self, listener):
        while True:
            try:
                client, _ = listener.accept()
            except OSError:
                return
            with self.lock:
                self.connections.add(client)
            threading.Thread(target=self.serve, args=(client,), daemon=True).start()

    def serve(self, client):
        try:
            client.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            head = b""
            while b"\r\n\r\n" not in head:
                data = client.recv(65536)
                if not data:
                    return
                head += data
            head, rest = head.split(b"\r\n\r\n", 1)
            lines = head.decode("latin-1").split("\r\n")
            method, target, _ = lines[0].split(" ", 2)
            path = urlsplit(target).path
            self.requests.append((time.time(), method, target))
            if path.startswith("/app-dist/"):
                self.answer_bundle(client, method, path[len("/app-dist/") :], lines)
            else:
                self.relay(client, lines, rest)
        except (OSError, ValueError):
            pass
        finally:
            with self.lock:
                self.connections.discard(client)
            hang_up(client)

    def answer_bundle(self, client, method, name, lines):
        bundle = self.bundle
        headers = {
            line.split(":", 1)[0].lower(): line.split(":", 1)[1].strip()
            for line in lines[1:]
            if ":" in line
        }
        status, kind, body = "404 Not Found", "text/plain", b""
        extra = ""
        if method == "OPTIONS":
            status = "204 No Content"
        elif bundle and name == "manifest.json":
            if headers.get("if-none-match", "").strip('"') == bundle.version:
                status = "304 Not Modified"
            else:
                status, kind = "200 OK", "application/json"
                body = json.dumps(
                    {"version": bundle.version, "files": bundle.files}
                ).encode()
            extra = f'ETag: "{bundle.version}"\r\n'
        elif bundle and unquote(name) in bundle.files:
            if self.cut_after is not None and len(self.bundle_files) >= self.cut_after:
                self.stop()
                return
            self.bundle_files.append(unquote(name))
            with open(os.path.join(bundle.directory, unquote(name)), "rb") as source:
                body = source.read()
            kind = KINDS.get(os.path.splitext(name)[1], "application/octet-stream")
            status = "200 OK"
        origin = headers.get("origin", "*")
        client.sendall(
            (
                f"HTTP/1.1 {status}\r\nContent-Type: {kind}\r\n"
                f"Content-Length: {len(body)}\r\n{extra}"
                f"Access-Control-Allow-Origin: {origin}\r\n"
                "Access-Control-Allow-Headers: if-none-match, content-type\r\n"
                "Access-Control-Expose-Headers: etag\r\n"
                "Cache-Control: no-store\r\nConnection: close\r\n\r\n"
            ).encode()
            + (b"" if method == "HEAD" else body)
        )

    def relay(self, client, lines, rest):
        upgrade = any(line.lower().startswith("upgrade:") for line in lines[1:])
        if not upgrade:  # one request per connection keeps the relay simple
            lines = [li for li in lines if not li.lower().startswith("connection:")]
            lines.append("Connection: close")
        if lines[0].startswith("GET /api/progress"):
            time.sleep(self.progress_delay)
        server = socket.create_connection(("127.0.0.1", self.upstream), 10)
        server.settimeout(None)
        with self.lock:
            self.connections.add(server)
        try:
            server.sendall("\r\n".join(lines).encode("latin-1") + b"\r\n\r\n" + rest)
            up = threading.Thread(target=pump, args=(client, server), daemon=True)
            up.start()
            content = "/api/blob" in lines[0]
            pump(server, client, self.pace if content else None)
        finally:
            with self.lock:
                self.connections.discard(server)
            hang_up(server)

    def pace(self, count):
        rate = self.rate
        if not rate:
            return
        with self.lock:
            now = time.monotonic()
            start = max(now, self.next_send)
            self.next_send = start + count / rate
        time.sleep(max(0.0, start - now))


def pump(source, target, pace=None):
    try:
        while True:
            data = source.recv(16384)
            if not data:
                break
            if pace:
                pace(len(data))
            target.sendall(data)
        target.shutdown(socket.SHUT_WR)
    except OSError:
        pass


def hang_up(connection):
    try:
        connection.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass
    connection.close()

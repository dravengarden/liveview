"""The loopback services of the gate: an object store and the app's origin.

`ObjectStore` speaks the few S3 calls the LiveView server makes. `Origin` is
the address baked into the app: it relays to the LiveView server, serves the
web bundle under test the way a deployed server serves an app update, and can
be throttled, cut off, or stopped to test the reader's offline behaviour.
"""
import hashlib
import json
import os
import re
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 256
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        pass


def unchunk(body):
    """Decode aws-chunked framing: `size;extensions CRLF data CRLF`..."""
    out = bytearray()
    at = 0
    while True:
        end = body.index(b"\r\n", at)
        size = int(body[at:end].split(b";")[0], 16)
        if size == 0:
            return bytes(out)
        out += body[end + 2 : end + 2 + size]
        at = end + 2 + size + 2


class ObjectStore:
    """Path-style S3 over one directory. Keys are content hashes."""

    def __init__(self, root, port):
        os.makedirs(root, exist_ok=True)
        store = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_):
                pass

            def path_of(self):
                parts = unquote(urlsplit(self.path).path).strip("/").split("/", 1)
                if len(parts) < 2 or not parts[1]:
                    return None
                name = hashlib.sha256(parts[1].encode()).hexdigest()
                return os.path.join(store.root, name)

            def body(self):
                if "chunked" in self.headers.get("Transfer-Encoding", ""):
                    data = bytearray()
                    while True:
                        size = int(self.rfile.readline().split(b";")[0], 16)
                        data += self.rfile.read(size)
                        self.rfile.readline()
                        if size == 0:
                            break
                    data = bytes(data)
                else:
                    data = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                if "aws-chunked" in self.headers.get("Content-Encoding", ""):
                    data = unchunk(data)
                return data

            def answer(self, status, headers=(), body=b"", length=None):
                self.send_response(status)
                for name, value in headers:
                    self.send_header(name, value)
                self.send_header(
                    "Content-Length", str(len(body) if length is None else length)
                )
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)

            def missing(self):
                self.answer(
                    404,
                    [("Content-Type", "application/xml")],
                    b"<Error><Code>NoSuchKey</Code><Message>none</Message></Error>",
                )

            def do_PUT(self):
                data = self.body()
                path = self.path_of()
                if path:
                    kind = self.headers.get("Content-Type", "application/octet-stream")
                    temporary = f"{path}.{threading.get_ident()}"
                    with open(temporary, "wb") as out:
                        out.write(kind.encode() + b"\n" + data)
                    os.replace(temporary, path)
                self.answer(200, [("ETag", '"0"')])

            def do_GET(self):
                path = self.path_of()
                if path is None:
                    self.answer(200, [("Content-Type", "application/xml")])
                    return
                try:
                    with open(path, "rb") as source:
                        kind = source.readline().strip().decode()
                        data = source.read()
                except FileNotFoundError:
                    self.missing()
                    return
                headers = [("Content-Type", kind), ("ETag", '"0"')]
                wanted = re.match(r"bytes=(\d*)-(\d*)$", self.headers.get("Range", ""))
                if wanted and (wanted.group(1) or wanted.group(2)):
                    total = len(data)
                    if wanted.group(1):
                        first = int(wanted.group(1))
                        last = min(int(wanted.group(2) or total - 1), total - 1)
                    else:
                        first, last = max(0, total - int(wanted.group(2))), total - 1
                    if first >= total:
                        self.answer(416, [("Content-Range", f"bytes */{total}")])
                        return
                    headers.append(("Content-Range", f"bytes {first}-{last}/{total}"))
                    data = data[first : last + 1]
                    self.answer(206, headers, data)
                    return
                self.answer(200, headers, data)

            do_HEAD = do_GET

            def do_DELETE(self):
                path = self.path_of()
                if path and os.path.exists(path):
                    os.unlink(path)
                self.answer(204)

            def do_POST(self):
                body = self.body()  # DeleteObjects
                for key in re.findall(rb"<Key>([^<]+)</Key>", body):
                    name = hashlib.sha256(key).hexdigest()
                    try:
                        os.unlink(os.path.join(store.root, name))
                    except FileNotFoundError:
                        pass
                self.answer(
                    200, [("Content-Type", "application/xml")], b"<DeleteResult/>"
                )

        self.root = str(root)
        self.server = QuietServer(("127.0.0.1", port), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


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

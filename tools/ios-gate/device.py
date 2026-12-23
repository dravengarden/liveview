"""One iOS Simulator with the LiveView app in it."""
import glob
import json
import os
import re
import shutil
import socket
import subprocess
import time

BUNDLE_ID = "xyz.stormbird.liveview"
BRIDGE_PORT = 4170  # LvDevBridge.swift
TOUCH_PORT = 4171  # touch/GateTouch.m
TOUCH_START = 240  # seconds; the first start on a new, busy simulator needs over 100
QUIET = {"stdin": subprocess.DEVNULL}


def simctl(*arguments, seconds=120, check=True):
    result = subprocess.run(
        ["xcrun", "simctl", *map(str, arguments)],
        capture_output=True, text=True, timeout=seconds, **QUIET,
    )  # fmt: skip
    if check and result.returncode:
        problem = (result.stderr or result.stdout).strip().splitlines()
        raise RuntimeError(f"simctl {arguments[0]}: {' '.join(problem)[-300:]}")
    return result.stdout.strip()


def version_key(text):
    return [int(number) for number in re.findall(r"\d+", text)]


def choose(kind):
    """The newest installed iOS runtime and the newest device of a kind."""
    runtimes = [
        runtime
        for runtime in json.loads(simctl("list", "-j", "runtimes"))["runtimes"]
        if runtime.get("isAvailable") and runtime["name"].startswith("iOS")
    ]
    if not runtimes:
        raise RuntimeError("no iOS Simulator runtime is installed")
    runtime = max(runtimes, key=lambda r: version_key(r["version"]))
    names = {
        device["name"]: device["identifier"]
        for device in runtime.get("supportedDeviceTypes", [])
    }
    if not names:
        listed = json.loads(simctl("list", "-j", "devicetypes"))["devicetypes"]
        names = {device["name"]: device["identifier"] for device in listed}
    pattern = r"^iPhone \d+ Pro$" if kind == "iphone" else r"^iPad .*11-inch"
    fitting = [name for name in names if re.search(pattern, name)]
    if not fitting:
        raise RuntimeError(f"no {kind} device type for {runtime['name']}")

    def rank(name):
        chip = re.search(r"\(M(\d+)\)", name)
        return ("Pro" in name, int(chip.group(1)) if chip else 0, version_key(name))

    name = max(fitting, key=rank)
    return name, names[name], runtime["identifier"], runtime["name"]


def ask(port, payload, seconds):
    """Send one request in one piece and read until the peer closes."""
    with socket.create_connection(("127.0.0.1", port), timeout=seconds) as link:
        link.sendall(payload)
        answer = bytearray()
        while True:
            data = link.recv(65536)
            if not data:
                return bytes(answer)
            answer += data


class Device:
    def __init__(self, kind, state_dir, children, log_dir):
        self.kind = kind
        self.children = children
        self.log_dir = log_dir
        self.record = os.path.join(state_dir, f"simulator-{kind}.json")
        self.runner = None
        self.udid = None
        self.label = kind

    # -- the simulator --------------------------------------------------------

    def create(self):
        """Create the gate's own simulator once and reuse it in later calls."""
        if os.path.exists(self.record):
            with open(self.record, encoding="utf-8") as source:
                saved = json.load(source)
            if saved["udid"] in simctl("list", "devices"):
                self.udid, self.label = saved["udid"], saved["label"]
                return False
        name, device_type, runtime, runtime_name = choose(self.kind)
        self.udid = simctl("create", f"lv-gate-{self.kind}", device_type, runtime)
        self.label = f"{name}, {runtime_name}"
        with open(self.record, "w", encoding="utf-8") as out:
            json.dump({"udid": self.udid, "label": self.label}, out)
        return True

    def boot(self):
        simctl("boot", self.udid, check=False)
        simctl("bootstatus", self.udid, "-b", seconds=400)
        simctl("ui", self.udid, "appearance", "light", check=False)

    def shutdown(self):
        if self.runner:
            self.children.stop(self.runner)
            self.runner = None
        if self.udid:
            simctl("shutdown", self.udid, check=False, seconds=40)

    def start_touch(self, xctestrun):
        """Start the UI test that performs touches, and wait for its port."""
        self.touch_file = xctestrun
        for _ in range(2):
            log = open(os.path.join(self.log_dir, f"touch-{self.kind}.log"), "ab")
            self.runner = self.children.start(
                [
                    "xcodebuild", "test-without-building", "-xctestrun", xctestrun,
                    "-destination", f"id={self.udid}",
                    "-parallel-testing-enabled", "NO",
                    "-test-timeouts-enabled", "NO",
                ],
                stdout=log,
            )  # fmt: skip
            deadline = time.monotonic() + TOUCH_START
            while time.monotonic() < deadline and self.runner.poll() is None:
                try:
                    ask(TOUCH_PORT, b"?\n", 5)
                    return
                except OSError:
                    time.sleep(0.5)
            self.children.stop(self.runner)
        raise RuntimeError("the touch runner did not start; see the touch log")

    def touch(self, line):
        try:
            answer = ask(TOUCH_PORT, line.encode() + b"\n", 40).decode().strip()
        except OSError:
            # A crashed test process is a harness problem: start it again and
            # say so, instead of blaming the reader for a missing touch.
            self.start_touch(self.touch_file)
            raise RuntimeError("the touch runner stopped and was restarted") from None
        if answer != "ok":
            raise RuntimeError(f"touch: {answer or 'no answer'}")

    # -- the app --------------------------------------------------------------

    def install(self, app, fresh=False):
        if fresh:
            self.terminate()
            simctl("uninstall", self.udid, BUNDLE_ID, check=False)
        simctl("install", self.udid, app)

    def launch(self):
        for attempt in range(5):
            try:
                simctl(
                    "launch", "--terminate-running-process", self.udid, BUNDLE_ID,
                    seconds=60,
                )  # fmt: skip
                return
            except (RuntimeError, subprocess.TimeoutExpired):
                if attempt == 4:
                    raise
                time.sleep(1.5)

    def resume(self):
        simctl("launch", self.udid, BUNDLE_ID)

    def terminate(self):
        simctl("terminate", self.udid, BUNDLE_ID, check=False)

    def home(self):
        self.touch("h")

    def gesture(self, points):
        self.touch("g " + ",".join(f"{t:.3f},{x:.1f},{y:.1f}" for t, x, y in points))

    def type(self, text):
        self.touch("k " + text)

    def screenshot(self, path):
        simctl("io", self.udid, "screenshot", "--type=jpeg", path, check=False)

    def appearance(self, value):
        simctl("ui", self.udid, "appearance", value)

    def request(self, path, body, seconds):
        """Ask the app's debug bridge, waiting while the app starts."""
        data = body.encode()
        payload = (
            f"POST {path} HTTP/1.1\r\nHost: localhost\r\n"
            f"Content-Length: {len(data)}\r\n\r\n"
        ).encode() + data
        deadline = time.monotonic() + 40
        while True:
            try:
                answer = ask(BRIDGE_PORT, payload, seconds)
                if answer:
                    return answer.split(b"\r\n\r\n", 1)[1].decode("utf-8", "replace")
            except (ConnectionError, IndexError):
                pass
            if time.monotonic() > deadline:
                raise RuntimeError("the app's debug bridge does not answer")
            time.sleep(0.15)

    def js(self, body, timeout=60):
        deadline = time.monotonic() + 20
        wrapped = f"return JSON.stringify((await (async () => {{{body}\n}})()) ?? null)"
        while True:
            answer = self.request("/aeval", wrapped, timeout)
            if not answer.startswith("ERR: "):
                return json.loads(answer)
            # The page is replaced during a launch or an update; ask again.
            gone = "no webview" in answer or "context" in answer.lower()
            if not gone or time.monotonic() > deadline:
                raise RuntimeError(f"page: {answer[5:300]} in {body[:120]!r}")
            time.sleep(0.2)

    def audio(self, command=None):
        """Native playback state, read without waking JavaScript."""
        answer = self.request("/audio", json.dumps(command) if command else "", 15)
        return json.loads(answer) if answer.startswith("{") else {}

    # -- its files ------------------------------------------------------------

    def data(self):
        return simctl("get_app_container", self.udid, BUNDLE_ID, "data")

    def web_root(self):
        found = glob.glob(
            os.path.join(
                self.data(), "Library", "Application Support", "**", "embedded-current"
            ),
            recursive=True,
        )
        if not found:
            raise RuntimeError("the app has not created its web directory")
        return os.path.dirname(found[0])

    def use_bundle(self, bundle, recorder=None):
        """Make `bundle` the app's current web version, as an update leaves it.

        With a recorder, its script runs before the reader's own code.
        """
        root = self.web_root()
        files = os.path.join(root, "files")
        safe = re.sub(r"[^A-Za-z0-9]", "_", bundle.version)
        version = os.path.join(root, "roots", safe)
        os.makedirs(files, exist_ok=True)
        os.makedirs(version, exist_ok=True)
        names = [name for name in bundle.files if name != "index.html"]
        for name in names:
            target = os.path.join(files, name)
            if not os.path.exists(target) or "-" not in name:
                shutil.copyfile(os.path.join(bundle.directory, name), target)
        with open(os.path.join(bundle.directory, "index.html"), encoding="utf-8") as page:
            html = page.read()
        if recorder:
            html = html.replace("<head>", f"<head><script>{recorder}</script>", 1)
        with open(os.path.join(version, "index.html"), "w", encoding="utf-8") as out:
            out.write(html)
        with open(os.path.join(version, "manifest.json"), "w", encoding="utf-8") as out:
            json.dump({"version": bundle.version, "assets": names}, out)
        with open(os.path.join(root, "current"), "w", encoding="utf-8") as out:
            out.write(bundle.version)

    def audio_files(self):
        """Downloaded narration: name, size and modification time."""
        found = {}
        for path in glob.glob(
            os.path.join(self.data(), "Library", "**", "lv-audio", "*"), recursive=True
        ):
            if os.path.isfile(path) and not path.endswith(".json"):
                state = os.stat(path)
                found[os.path.basename(path)] = [state.st_size, int(state.st_mtime)]
        return found

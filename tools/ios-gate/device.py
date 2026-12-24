"""One iOS Simulator with the LiveView app in it."""
import glob
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import time

import hang
from proc import OutOfBudget

BUNDLE_ID = "xyz.stormbird.liveview"
BRIDGE_PORT = 4170  # LvDevBridge.swift
TOUCH_PORT = 4171  # touch/GateTouch.m
OWN = "lv-gate-"  # the names of the gate's simulators start with this
MAX_HANGS = 2  # full reports per device and call
TOUCH_START = 240  # seconds; the first start on a new, busy simulator needs over 100
QUIET = {"stdin": subprocess.DEVNULL}
PULSE = """
const begun = performance.now();
let frames = 0, timers = 0, going = true;
const frame = () => { if (going) { frames++; requestAnimationFrame(frame); } };
requestAnimationFrame(frame);
const timer = setInterval(() => { timers++; }, 50);
globalThis.__gatePulse = { stop() {
  going = false;
  clearInterval(timer);
  return {
    ms: Math.round(performance.now() - begun), frames, timers,
    visible: document.visibilityState, focus: document.hasFocus(),
    moving: document.getAnimations?.().length ?? null,
  };
} };
return true;
"""


class Blocked(RuntimeError):
    """The app runs but does not answer; `host` says why, if the Mac is at fault."""

    def __init__(self, message, host=None):
        super().__init__(message)
        self.host = host


class NotUp(RuntimeError):
    """The app was launched, but its debug bridge never opened. The Mac is not blamed."""


def simctl(*arguments, seconds=120, check=True):
    result = subprocess.run(
        ["xcrun", "simctl", *map(str, arguments)],
        capture_output=True, text=True, timeout=seconds, **QUIET,
    )  # fmt: skip
    if check and result.returncode:
        problem = (result.stderr or result.stdout).strip().splitlines()
        raise RuntimeError(f"simctl {arguments[0]}: {' '.join(problem)[-300:]}")
    return result.stdout.strip()


def booted():
    """(own, foreign) simulators that run now, as [udid, name].

    The gate names its simulators itself, so it knows them without its cache, too.
    """
    listed = json.loads(simctl("list", "-j", "devices", "booted", seconds=30))["devices"]
    running = [
        [one["udid"], one["name"]]
        for devices in listed.values()
        for one in devices
        if one.get("state") == "Booted"
    ]
    names = [OWN + kind for kind in ("iphone", "ipad")]
    own = [one for one in running if one[1] in names]
    return own, [one for one in running if one not in own]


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
    def __init__(self, kind, state_dir, children, log_dir, left=lambda: 3600.0):
        """`left()` is the time this call may still spend on work."""
        self.kind = kind
        self.children = children
        self.log_dir = log_dir
        self.record = os.path.join(state_dir, f"simulator-{kind}.json")
        self.left = left
        self.runner = None
        self.udid = None
        self.pid = None  # of the app, once this call has launched it
        self.launched = None  # when and how, for `absence`
        self.absences = 0
        self.hangs = 0
        self.web_start = None  # hang.web_start, if a report saw it
        self.host = None  # what is wrong with the Mac, once a report found it
        self.label = kind

    def within(self, seconds, what):
        """At most the time that is left; stop here if that is nothing."""
        left = self.left()
        if left < 3:
            raise OutOfBudget(what)
        return min(seconds, left)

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
        self.udid = simctl("create", OWN + self.kind, device_type, runtime)
        self.label = f"{name}, {runtime_name}"
        with open(self.record, "w", encoding="utf-8") as out:
            json.dump({"udid": self.udid, "label": self.label}, out)
        return True

    def boot(self):
        simctl("boot", self.udid, check=False)
        what = f"boot the {self.kind} simulator"
        try:
            simctl("bootstatus", self.udid, "-b", seconds=self.within(400, what))
        except subprocess.TimeoutExpired:
            self.within(400, what)
            raise RuntimeError("the simulator did not boot in 400 s") from None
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
            what = f"start the {self.kind} touch runner"
            deadline = time.monotonic() + self.within(TOUCH_START, what)
            while time.monotonic() < deadline and self.runner.poll() is None:
                try:
                    ask(TOUCH_PORT, b"?\n", 5)
                    return
                except OSError:
                    time.sleep(0.5)
            self.children.stop(self.runner)
            self.within(TOUCH_START, what)
        raise RuntimeError("the touch runner did not start; see the touch log")

    def touch(self, line):
        try:
            answer = ask(
                TOUCH_PORT, line.encode() + b"\n", self.within(40, "a touch")
            ).decode().strip()
        except OSError:
            # A crashed test process is a harness problem: start it again and
            # say so, instead of blaming the reader for a missing touch.
            self.start_touch(self.touch_file)
            raise RuntimeError("the touch runner stopped and was restarted") from None
        if not answer.startswith("ok"):
            raise RuntimeError(f"touch: {answer or 'no answer'}")
        return [tuple(map(int, one.split(","))) for one in answer[2:].split()]

    # -- the app --------------------------------------------------------------

    def install(self, app, fresh=False):
        if fresh:
            self.terminate()
            simctl("uninstall", self.udid, BUNDLE_ID, check=False)
        simctl("install", self.udid, app)

    def launch(self):
        self.launched = {"at": time.time(), "said": "", "refused": []}
        for attempt in range(5):
            try:
                answer = simctl(
                    "launch", "--terminate-running-process", self.udid, BUNDLE_ID,
                    seconds=self.within(60, "launch the app"),
                )  # fmt: skip
                self.pid = answer.rsplit(" ", 1)[-1]  # "bundle: pid"
                self.launched["said"] = answer
                return
            except (RuntimeError, subprocess.TimeoutExpired) as problem:
                self.launched["refused"].append(str(problem)[:300])
                if attempt == 4:
                    raise NotUp(
                        f"the app could not be launched: {problem}; {self.absence()}"
                    ) from None
                time.sleep(1.5)

    def resume(self):
        simctl("launch", self.udid, BUNDLE_ID)

    def terminate(self):
        simctl("terminate", self.udid, BUNDLE_ID, check=False)

    def home(self):
        self.touch("h")

    def gesture(self, *strokes):
        """Strokes of (time, x, y) points, one after the other.

        A stroke starts at its first time, or as soon as the one before it is
        finished. Returns when each was sent and finished, in ms since 1970.
        """
        return self.touch(
            "g "
            + ";".join(
                ",".join(f"{t:.3f},{x:.1f},{y:.1f}" for t, x, y in points)
                for points in strokes
            )
        )

    def type(self, text):
        self.touch("k " + text)

    def screenshot(self, path):
        simctl("io", self.udid, "screenshot", "--type=jpeg", path, check=False)

    def appearance(self, value):
        simctl("ui", self.udid, "appearance", value)

    def request(self, path, body, seconds):
        """Ask the app's debug bridge, waiting while the app starts."""
        if self.launched is None:
            # Waiting would only look like an app that does not come up.
            raise RuntimeError(f"the gate asked {path} before it had started the app")
        data = body.encode()
        payload = (
            f"POST {path} HTTP/1.1\r\nHost: localhost\r\n"
            f"Content-Length: {len(data)}\r\n\r\n"
        ).encode() + data
        deadline = time.monotonic() + 40
        while True:
            try:
                answer = ask(BRIDGE_PORT, payload, self.within(seconds, path))
                if answer:
                    return answer.split(b"\r\n\r\n", 1)[1].decode("utf-8", "replace")
            except socket.timeout:
                self.within(seconds, path)
                found = self.examine()
                raise Blocked(
                    f"the app did not answer {path} for {seconds} s; {found}", self.host
                ) from None
            except (ConnectionError, IndexError):
                pass
            if time.monotonic() > deadline:
                raise NotUp(f"the app's debug bridge never answered; {self.absence()}")
            time.sleep(0.15)

    def glance(self, path):
        """What the bridge says within 3 seconds, or "": no waiting, no evidence."""
        body = b"1" if path == "/eval" else b""
        head = f"POST {path} HTTP/1.1\r\nContent-Length: {len(body)}\r\n\r\n".encode()
        try:
            return ask(BRIDGE_PORT, head + body, 3).decode("utf-8", "replace")
        except OSError:
            return ""

    def answers(self, path):
        return bool(self.glance(path))

    def audio_now(self):
        """Native playback state like `audio`, or None if the app does not answer."""
        said = self.glance("/audio").partition("\r\n\r\n")[2]
        try:
            state = json.loads(said)
        except ValueError:
            return None
        return state if isinstance(state, dict) else None

    def examine(self):
        """Say why the app may be stuck; the details go to hang-*.log."""
        self.hangs += 1
        if self.hangs > MAX_HANGS:
            return "see the earlier hang-*.log"
        base = f"hang-{self.kind}-{self.hangs}"
        try:
            found, self.host, self.web_start = hang.report(
                os.path.join(self.log_dir, base), self.udid, self.pid,
                self.answers, self.left,
            )  # fmt: skip
        except Exception as problem:  # evidence is never worth the result
            found = f"no evidence: {problem}"
        return f"{found} ({base}-*.log)"

    def absence(self):
        """Say why nothing answers after a launch; the details go to not-up-*.log."""
        self.absences += 1
        if self.absences > MAX_HANGS:
            return "see the earlier not-up-*.log"
        base = f"not-up-{self.kind}-{self.absences}"
        try:
            found = hang.absent(
                os.path.join(self.log_dir, base), self.udid, self.pid, self.launched,
                BRIDGE_PORT, self.left,
            )  # fmt: skip
        except Exception as problem:  # evidence is never worth the result
            found = f"no evidence: {problem}"
        return f"{found} ({base}-*.log)"

    def stuck_in_audio(self):
        """(whether the main thread hangs in the audio libraries, what was seen)."""
        text = hang.app_sample(self.pid)
        if "Call graph" not in text:
            return False, self.absence()
        with open(os.path.join(self.log_dir, "first-playback-app-sample.log"), "w",
                  encoding="utf-8") as out:  # fmt: skip
            out.write(text[: hang.HEAD])
        return hang.in_audio(text), "main thread in " + " < ".join(
            reversed(hang.main_thread(text))
        )

    def js(self, body, timeout=30):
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

    def pulse(self):
        """Whether the page gets frames and timers, and whether it is visible.

        Counted by the page, but timed here: a page without timers cannot say so.
        """
        if not self.answers("/eval"):
            return "the page does not answer"
        try:
            self.js(PULSE)
            time.sleep(1)
            return self.js("return globalThis.__gatePulse.stop()")
        except (RuntimeError, ValueError, OutOfBudget) as problem:
            return f"{type(problem).__name__}: {problem}"[:300]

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
        """Downloaded narration by key: size, SHA-256 and modification time.

        The time is only a record: the shell sets it to now whenever it loads a
        file, for its own bookkeeping. A `.part` is a download that is not finished.
        """
        found = {}
        for path in glob.glob(
            os.path.join(self.data(), "Library", "**", "lv-audio", "*"), recursive=True
        ):
            name = os.path.basename(path)
            if name.startswith("_") or name.endswith(".json"):
                continue  # the shell's own notes
            try:
                with open(path, "rb") as source:
                    digest = hashlib.sha256(source.read()).hexdigest()
                state = os.stat(path)
            except (FileNotFoundError, IsADirectoryError):
                continue  # moved into place just now
            found[name] = {
                "size": state.st_size, "sha256": digest, "used": int(state.st_mtime),
            }  # fmt: skip
        return found

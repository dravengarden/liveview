#!/usr/bin/env python3
"""LiveView's acceptance gate in the real iOS Simulator WKWebView.

    python3 -B tools/ios-gate/gate.py --suite probe|functional|perf|update \\
        --out DIR --cache DIR --budget-s SECONDS

Exit 0: complete and passed. 1: failed. 2: out of budget or undecided, call again.
See README.md in this directory.
"""
import argparse
import fcntl
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import backend as backends  # noqa: E402
import build  # noqa: E402
import checks  # noqa: E402
import device as devices  # noqa: E402
import hang  # noqa: E402
import library  # noqa: E402
import mac  # noqa: E402
import netlib  # noqa: E402
import perf  # noqa: E402
import prompt  # noqa: E402
from large import large_library  # noqa: E402
from page import Missing, Page  # noqa: E402
from proc import Children, OutOfBudget  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
CLEANUP = 40  # seconds kept free to stop everything and write the result
SESSION = 240  # least time worth starting a simulator the gate has used before
FIRST_SESSION = 460  # the same for a new one, which prepares itself for minutes
CHECK = 75  # least time worth starting one function check for
LONG_CHECKS = {
    "tap_window": 230, "offline": 200, "offline_audio": 200, "cold_resume": 110,
    "background_audio": 90, "cold_start": 230, "keyboard": 160, "chapter_switch": 100,
    "large_library": 420, "status_bar": 110,
}  # fmt: skip
SILENCE = 3600  # seconds to believe that this Mac cannot play sound
SOUND_TRY = 75  # seconds the first playback of a call may need, with its prompt
UPDATE = 360
SETTLE = 120  # most seconds to wait for a Mac that is busy after a boot
MAX_SHOTS = 16
MAX_NOTES = 40
MAX_LOG = 1_000_000
MAX_OUT = 14 * 1024 * 1024  # the whole output directory
URGENT = ("FAILED", "UNDECIDED", "SKIPPED", "missing", "out of budget", "stopped")
EARLIER = ("earlier", "attempt failed")  # a repeat must not push these out
MAX_RUNS = 7
SYNC_RATE = 300_000  # bytes per second of content during a load run
CONTROLS = (checks.shelf_return, checks.cold_resume)  # the old bundle has these defects
COMPARED = (checks.first_paint, checks.tap_window, checks.keyboard, checks.chapter_switch)  # here it only shows a difference


class Stopped(BaseException):
    """SIGTERM or SIGINT arrived."""


class Clock:
    def __init__(self, seconds):
        self.begun = time.monotonic()
        self.end = self.begun + seconds

    def left(self):
        return self.end - CLEANUP - time.monotonic()

    def need(self, seconds, what):
        if self.left() < seconds:
            raise OutOfBudget(what)


class Report:
    """gate.json, rewritten after every step so that it is always current."""

    def __init__(self, out, suite):
        self.out = out
        self.path = os.path.join(out, "gate.json")
        self.shots = 0
        self.step_begun = time.monotonic()
        shutil.rmtree(os.path.join(out, "screenshots"), ignore_errors=True)
        self.log = open(os.path.join(out, "gate.log"), "a", encoding="utf-8")
        self.data = {
            "suite": suite, "ok": False, "complete": False, "step": "start",
            "tests_passed": 0, "tests_failed": 0, "tests_skipped": 0,
            "build_ms": 0, "test_ms": 0, "notes": [],
        }  # fmt: skip
        self.write()

    def write(self):
        with open(self.path + ".new", "w", encoding="utf-8") as out:
            json.dump(self.data, out, indent=1, ensure_ascii=False)
            out.write("\n")
        os.replace(self.path + ".new", self.path)

    def say(self, text):
        line = f"{time.strftime('%H:%M:%S')} {text}"
        print(line, flush=True)
        self.log.write(line + "\n")
        self.log.flush()

    def step(self, text, done=False):
        if done:
            self.note(text)
        else:
            self.data["step"] = text
            self.step_begun = time.monotonic()
        self.say(text)
        self.write()

    def note(self, text):
        """Keep the most telling lines: what failed comes first."""
        text = " ".join(str(text).split())[:300]
        notes = self.data["notes"]
        if text not in notes:
            notes.append(text)
            notes.sort(
                key=lambda line: 0 if line.startswith(URGENT)
                else 1 if line.startswith(EARLIER) else 2
            )  # fmt: skip
            del notes[MAX_NOTES:]

    def raw(self, name, value):
        with open(os.path.join(self.out, name), "w", encoding="utf-8") as out:
            json.dump(value, out, separators=(",", ":"))

    def shot(self, device, name):
        if self.shots >= MAX_SHOTS:
            return
        self.shots += 1
        directory = os.path.join(self.out, "screenshots")
        os.makedirs(directory, exist_ok=True)
        safe = re.sub(r"[^A-Za-z0-9_-]+", "-", name)
        try:
            device.screenshot(os.path.join(directory, f"{safe}.jpg"))
        except Exception as problem:  # a picture is never worth a failure
            self.say(f"no screenshot: {problem}")

    def close(self):
        self.write()
        self.log.close()
        for name in os.listdir(self.out):
            path = os.path.join(self.out, name)
            if name.endswith(".log") and os.path.getsize(path) > MAX_LOG:
                with open(path, "rb") as source:
                    source.seek(-MAX_LOG, os.SEEK_END)
                    tail = source.read()
                with open(path, "wb") as out:
                    out.write(b"[shortened]\n" + tail)
        self.trim()

    def trim(self):
        """Drop the largest files until the directory is small enough."""
        files = [
            os.path.join(directory, name)
            for directory, _, names in os.walk(self.out)
            for name in names
            if name != "gate.json"
        ]
        files.sort(key=os.path.getsize)
        total = sum(map(os.path.getsize, files))
        while files and total > MAX_OUT:
            total -= os.path.getsize(files[-1])
            os.unlink(files.pop())


class State:
    """Finished work of one suite, kept in the cache between calls."""

    def __init__(self, path, key):
        self.path = path
        self.data = {"key": key, "results": {}, "earlier": []}
        if os.path.exists(path):
            with open(path, encoding="utf-8") as source:
                saved = json.load(source)
            if saved.get("key") == key:
                self.data = saved
        self.results = self.data["results"]

    def save(self):
        with open(self.path + ".new", "w", encoding="utf-8") as out:
            json.dump(self.data, out, separators=(",", ":"))
        os.replace(self.path + ".new", self.path)

    def put(self, name, value):
        self.results[name] = value
        self.save()


def output_of(*command):
    try:
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=60,
            stdin=subprocess.DEVNULL,
        )  # fmt: skip
    except (OSError, subprocess.TimeoutExpired):
        return None
    text = (result.stdout or result.stderr).strip()
    return text if result.returncode == 0 else None


def machine():
    """An opaque name for this Mac: old and new must come from the same one."""
    text = output_of("/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice") or ""
    found = re.search(r'"IOPlatformUUID" = "([^"]+)"', text)
    name = found.group(1) if found else platform.node()
    return hashlib.sha256(name.encode()).hexdigest()[:12]


def probe(report, cache):
    """Versions and what is missing. Installs nothing."""
    missing = []
    report.step("probe")
    facts = {
        "macOS": output_of("/usr/bin/sw_vers", "-productVersion"),
        "chip": output_of("/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"),
        "cores": output_of("/usr/sbin/sysctl", "-n", "hw.ncpu"),
        "memory_bytes": output_of("/usr/sbin/sysctl", "-n", "hw.memsize"),
        "python": platform.python_version(),
        "xcode": output_of("/usr/bin/xcodebuild", "-version"),
        "git": output_of("/usr/bin/git", "--version"),
        "sqlite": sqlite3.sqlite_version,
    }
    for name, value in facts.items():
        report.note(f"{name}: {value or 'MISSING'}")
        if not value:
            missing.append(name)
    if facts["xcode"] and output_of("/usr/bin/xcodebuild", "-checkFirstLaunchStatus") is None:
        missing.append("Xcode first launch: sudo xcodebuild -runFirstLaunch")
    if sqlite3.sqlite_version_info < backends.SQLITE:
        missing.append("a system Python whose SQLite is %d.%d or later" % backends.SQLITE)
    for kind in ("iphone", "ipad"):
        try:
            name, _, _, runtime = devices.choose(kind)
            report.note(f"{kind} simulator: {name}, {runtime}")
        except Exception as problem:
            missing.append(f"{kind} simulator: {problem}")
    sound = output_of("/usr/sbin/system_profiler", "SPAudioDataType") or ""
    report.note(
        "audio output: "
        + ("present" if "Output" in sound else "none found; playback may not run")
    )
    free = shutil.disk_usage(cache).free // 10**9
    report.note(f"free disk: {free} GB")
    if free < 15:
        missing.append("15 GB of free disk space")
    for name in build.PINS:
        marker = os.path.join(cache, "steps", f"tool-{name}")
        present = os.path.exists(marker)
        report.note(f"tool {name}: {'installed' if present else 'installed on first use'}")
    for port in (4160, 4161, 4164, 4170, 4171):
        if backends.listening(port):
            missing.append(f"loopback port {port} is in use")
    microphone(report)
    for name in missing:
        report.note(f"missing: {name}")
    report.data.update(ok=not missing, complete=True, tests_passed=len(facts))
    report.data["tests_failed"] = len(missing)
    return 0 if not missing else 1


def microphone(report):
    """Whether the gate could answer the Simulator's microphone prompt. Only looks."""
    away = prompt.elsewhere()
    report.note(f"microphone prompt: {away or 'this is the sandbox VM'}")
    may = prompt.access()
    if "problem" in may:
        report.note(f"user interface access: unknown, {may['problem']}")
        return
    report.note("user interface access: " + ", ".join(f"{k} {v}" for k, v in may.items()))
    if may["accessibility"]:
        seen = prompt.helper("look", lambda: 60.0)
        found = prompt.choose(seen.get("windows", []))[1]
        report.raw("prompt.json", seen)
        report.note(f"microphone prompt on the screen: {found or 'yes, with one button to refuse'}")


class Gate:
    def __init__(self, arguments, report, clock, children):
        self.suite = arguments.suite
        self.cache = arguments.cache
        self.out = arguments.out
        self.report = report
        self.clock = clock
        self.children = children
        self.backend = None
        self.device = None
        self.page = None
        self.undecided = False  # whether the Mac kept this call from a verdict
        self.watch = mac.Watch(quiet=self.suite == "perf")
        self.seen = []  # the Mac at the start and at every failure
        self.reserve = 0  # seconds the work after opening a device needs
        self.sound_tried = False  # whether this call has played once already
        self.pressed_play = False  # whether that came as far as asking the app to play
        self.prompts = []  # the microphone prompts this call found
        with open(os.path.join(HERE, "recorder.js"), encoding="utf-8") as source:
            self.recorder = source.read()

    # -- shared set-up --------------------------------------------------------

    def build(self):
        begun = time.monotonic()
        builder = build.Builder(self.cache, self.out, self.children, self.clock)
        try:
            built = builder.everything(self.report.step)
        finally:
            self.report.data["build_ms"] = int((time.monotonic() - begun) * 1000)
        self.built = built
        self.old = netlib.Bundle(built["old web bundle"])
        self.new = netlib.Bundle(built["new web bundle"])
        self.app_key = open(os.path.join(builder.steps, "app"), encoding="utf-8").read()
        inputs = [
            machine(), self.app_key, builder.web_key("new")[2],
            open(os.path.join(builder.steps, "server"), encoding="utf-8").read(),
            build.key_of(
                HERE,
                [
                    "touch",
                    *sorted(n for n in os.listdir(HERE) if n.endswith((".py", ".js"))),
                ],
            ),
        ]  # fmt: skip
        key = hashlib.sha256(json.dumps(inputs).encode()).hexdigest()[:20]
        states = os.path.join(self.cache, "state")
        os.makedirs(states, exist_ok=True)
        self.state = State(os.path.join(states, f"{self.suite}.json"), key)
        self.silence = State(os.path.join(states, "silence.json"), key)
        self.report.note(f"old bundle {self.old.version}, new bundle {self.new.version}")

    def start_backend(self):
        if self.backend:
            return
        self.report.step("start the server and publish the library")
        self.backend = backends.Backend(
            os.path.join(self.cache, "backend"), self.built["server"], self.out, self.children
        )
        # From the tree of the web build, which has the packages it needs.
        self.backend.large_library = [
            os.path.join(self.cache, "tools", "bun", "bun"),
            os.path.join(self.cache, "src", "web-new", "tools", "large-library", "serve.ts"),
        ]
        self.backend.start()
        self.backend.prepare_library()
        books = {book["slug"]: book["label"] for book in self.backend.books()}
        self.first_book = books[library.LONG_BOOK]

    # -- sound ----------------------------------------------------------------

    def silent(self):
        """Why this Mac could not play sound lately, or None."""
        known = self.silence.results.get("known")
        if known and 0 <= time.time() - known["at"] < SILENCE:
            return known["reason"]
        return None

    def fell_silent(self, reason):
        self.silence.put("known", {"at": time.time(), "reason": reason})

    def try_sound_again(self):
        self.silence.results.clear()
        self.silence.save()

    def sound_is_settled(self):
        """Whether this call will not try the sound (again) before the checks."""
        return self.sound_tried or prompt.elsewhere() is not None

    def try_sound(self):
        """Play once before anything is judged, and refuse the microphone if asked.

        Only on the sandbox VM and only with the access the gate has already.
        Elsewhere this does nothing, and the checks find out about the sound.
        """
        if self.sound_tried:
            return
        away = prompt.elsewhere()
        may = {} if away else prompt.access(self.clock.left)
        if away or not may.get("accessibility"):
            self.sound_tried = True
            why = away or may.get("problem") or (
                "macOS does not let it control the user interface (Accessibility for "
                f"{may.get('responsible')})"
            )  # fmt: skip
            self.report.step(f"the gate answers no microphone prompt: {why}", done=True)
            return
        if self.clock.left() - self.reserve < SOUND_TRY:
            self.report.step("no time to try the sound before the checks", done=True)
            return
        self.sound_tried = True
        # A prompt left by an earlier call blocks the app before it can answer or play.
        self.refuse(may)
        try:
            self.come_up()
            self.report.step("play once before the checks")
            played = self.play_once(may)
        except (Missing, RuntimeError, OSError, ValueError, KeyError, TypeError) as problem:
            self.report.say(f"the first playback: {type(problem).__name__}: {problem}")
            self.report.note(f"the first playback could not be tried: {problem}")
            played = False
        self.synced = False  # the bundle under test has yet to do it
        if played:
            self.try_sound_again()
            asked = "after that" if self.prompts else "no microphone prompt came, and"
            self.report.step(f"sound: {asked} playback moves and the page answers", done=True)
            self.page.stop_playback()
            return
        # The Mac is at fault only with proof: an open question, or an app that was asked
        # to play and hangs in the audio libraries although the question was refused.
        blocked = self.pressed_play and not (
            self.device.answers("/audio") and self.device.answers("/eval")
        )
        reason, seen = hang.nobody_answers(), "the first playback did not move"
        if blocked and not reason:
            in_audio, where = self.device.stuck_in_audio()
            seen = f"the app does not answer since it was asked to play ({where})"
            self.report.say(seen)
            if in_audio and os.path.exists(self.refusal()):
                reason = hang.STILL_BLOCKED
        if reason:
            self.fell_silent(reason)
            self.report.step(f"sound: playback checks are skipped: {reason}", done=True)
        else:
            self.try_sound_again()
            if not self.pressed_play:
                seen = "the app was never asked to play"
            self.report.step(
                f"sound: {seen}, and nothing shows that the Mac is why, so the playback "
                "checks decide", done=True,
            )  # fmt: skip
        self.relaunch()

    def come_up(self):
        """Start the app, if this call has not, and wait until its library is there.

        An app that was installed by an earlier call has not run yet. One that does not
        come up is started once more, and the notes keep what was found the first time.
        """
        for attempt in (1, 2):
            try:
                if attempt == 2 or not self.device.pid:
                    self.report.step("start the app")
                    self.page.launch()
                self.settle()
                return
            except devices.NotUp as problem:
                self.report.shot(self.device, f"not-up-{attempt}")
                if attempt == 2 or self.clock.left() - self.reserve < SOUND_TRY:
                    raise
                self.report.say(f"the app did not come up: {problem}")
                self.report.note(
                    f"THE APP DID NOT COME UP and was started once more: {problem}"
                )

    def refusal(self):
        """The file that says that the gate refused the microphone on this Mac."""
        return os.path.join(self.cache, "state", "microphone-refused")

    def refuse(self, may):
        """Answer a microphone prompt that is on the screen; at most two in a call."""
        if len(self.prompts) >= 2:
            return False
        record = prompt.answer(self.out, may, self.clock.left)
        if not record:
            return False
        self.prompts.append(record)
        self.report.step(record["said"], done=True)
        with open(os.path.join(self.out, "microphone-permission.log"), "a",
                  encoding="utf-8") as out:  # fmt: skip
            out.write(json.dumps(record, indent=1, ensure_ascii=False) + "\n")
        if record["refused"]:
            with open(self.refusal(), "w", encoding="utf-8") as out:
                out.write(record["at"])
        return True

    def play_once(self, may):
        """Whether playback moves while the page still answers."""
        for attempt in (1, 2):
            before = len(self.prompts)
            self.page.launch()
            self.page.open(checks.SPOKEN, "audio")
            self.page.press_play()
            self.pressed_play = True
            if self.moves(may):
                return True
            # Only an answer changes anything, so only then is a second start worth it.
            if attempt == 2 or len(self.prompts) == before:
                return False
            self.report.step("sound: still blocked after the answer; the app starts again",
                             done=True)  # fmt: skip

    def moves(self, may):
        end, first = time.monotonic() + 30, None
        while time.monotonic() < end and self.clock.left() > self.reserve:
            if self.refuse(may):
                end, first = time.monotonic() + 20, None
            state = self.device.audio_now()
            if state and state.get("playing"):
                position = state.get("position") or 0.0
                first = position if first is None else first
                if position - first >= 1 and self.device.answers("/eval"):
                    return True
            time.sleep(0.5)
        return False

    # -- the Mac --------------------------------------------------------------

    def look(self, name, since=None):
        """Record the state of the Mac and of the page. Returns the record."""
        found = {"when": name}
        if since is not None:
            # The page first: asking the Mac takes a while.
            found["pulse"] = self.device.pulse() if self.device and self.page else None
            found["latest_beat"], found["slowest_program"] = self.watch.worst(since)
            found["web_process"] = self.device and self.device.web_start
        found.update(mac.facts(self.clock.left))
        self.seen.append(found)
        self.report.raw("mac.json", {"seen": self.seen, "load": self.watch.load})
        return found

    def blame(self, name, since):
        """Why the Mac is behind a failure, or None. Never raises."""
        try:
            found = self.look(name, since)
            return mac.verdict(
                self.watch, since, found, found["pulse"], found["web_process"]
            )
        except Exception as problem:  # evidence is never worth the result
            self.report.say(f"no record of the Mac: {type(problem).__name__}: {problem}")
            return self.watch.stalled(since)

    def keep_awake(self, found):
        """Keep the display on during this call, if it would not stay on by itself."""
        if not mac.may_sleep(found):
            return
        asleep = found["display"].get("asleep")
        self.report.note(
            f"the display {'sleeps' if asleep else 'may fall asleep'}: caffeinate keeps it on"
        )
        # -u also wakes a display that sleeps already.
        self.children.start(
            [
                "/usr/bin/caffeinate", "-d", "-i", *(["-u"] if asleep else []),
                "-t", int(self.clock.left() + CLEANUP),
            ],
            subprocess.DEVNULL,
        )  # fmt: skip
        if asleep:
            time.sleep(3)
            self.look("after caffeinate")

    def tidy(self):
        """Shut down simulators an earlier call of the gate left running, and no others."""
        try:
            own, foreign = devices.booted()
        except (RuntimeError, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as problem:
            self.report.say(f"which simulators run is unknown: {problem}")
            return
        for udid, name in own:
            self.report.note(f"{name} was still running and is shut down first")
            devices.simctl("shutdown", udid, check=False)
        for udid, name in foreign:
            self.report.note(
                f"another simulator is running, not the gate's, and is left alone: {name} {udid}"
            )

    def rest(self, kind):
        """Wait until the Mac has time to spare after a boot, within a limit.

        Nothing is judged by it: whatever comes after counts, settled or not.
        """
        begun, samples = time.monotonic(), []
        ahead = self.reserve + (0 if self.sound_is_settled() else SOUND_TRY)
        limit = min(SETTLE, self.clock.left() - ahead)
        self.report.step(f"wait for the Mac to settle after booting the {kind} simulator")
        while True:
            samples.append(mac.activity(self.clock.left))
            waited = time.monotonic() - begun
            rested = mac.at_rest(samples)
            if rested or waited >= limit:
                break
            time.sleep(1)
        load, idle = samples[-1]
        self.report.note(
            f"{kind}: {'settled' if rested else 'STILL BUSY, going on'} after {waited:.0f} s: "
            f"load {load}, {'unknown' if idle is None else f'{idle:.0f} %'} idle"
        )
        self.seen.append({"when": f"{kind} booted", "waited": round(waited, 1),
                          "settled": rested, "load_and_idle": samples})  # fmt: skip

    # -- the device -----------------------------------------------------------

    def open_device(self, kind):
        """Boot the gate's simulator of this kind with the app installed."""
        if self.device and self.device.kind == kind:
            return
        self.close_device()
        states = os.path.join(self.cache, "state")
        used = os.path.join(states, f"started-{kind}")
        self.clock.need(
            SESSION if os.path.exists(used) else FIRST_SESSION, f"boot the {kind} simulator"
        )
        self.start_backend()
        self.report.step(f"boot the {kind} simulator")
        self.device = devices.Device(
            kind, states, self.children, self.out, self.clock.left
        )
        if self.device.create() and os.path.exists(used):
            os.unlink(used)
        self.device.boot()
        self.report.note(f"{kind}: {self.device.label}")
        self.report.step(f"start the {kind} touch runner")
        self.device.start_touch(self.built["touch runner"])
        open(used, "w").close()
        self.rest(kind)
        self.page = Page(self.device)
        self.page.first_book = self.first_book
        self.page.swap = self.swap
        self.page.follow_mac = lambda: mac.follow(self.watch, self.clock.left)
        self.synced = False
        marker = os.path.join(states, f"installed-{kind}")
        wanted = f"{self.device.udid} {self.app_key}"
        have = open(marker, encoding="utf-8").read() if os.path.exists(marker) else ""
        if have != wanted:
            self.install()
            with open(marker, "w", encoding="utf-8") as out:
                out.write(wanted)
        self.try_sound()

    def close_device(self):
        if self.device:
            self.device.shutdown()
            self.device = None

    def install(self):
        """A clean app. It starts once so that its directories exist."""
        self.backend.origin.bundle = None  # the embedded bundle stays
        self.device.install(self.built["app"], fresh=True)
        self.page.launch()
        self.synced = False

    def use(self, side):
        """Start a run: this side's bundle, and a reader without history."""
        bundle = self.old if side == "old" else self.new
        self.page.side = side
        self.device.terminate()
        self.device.use_bundle(self.old, self.recorder)
        self.device.use_bundle(self.new, self.recorder)
        self.device.use_bundle(bundle, self.recorder)
        self.backend.origin.bundle = bundle
        self.backend.forget_reader()
        self.page.launch()
        perf.reset_reader(self.page)
        self.page.launch()
        running = checks.running_version(self.page)
        if running != bundle.version:
            raise RuntimeError(f"the app runs {running} instead of {bundle.version}")

    def swap(self, side):
        """Change the bundle and nothing else; the next launch runs it."""
        bundle = self.old if side == "old" else self.new
        self.device.terminate()
        self.device.use_bundle(bundle, self.recorder)
        self.backend.origin.bundle = bundle

    def settle(self):
        if not self.synced:
            self.report.step("wait until the library is synchronized")
            checks.wait_synced(self.page, self.backend)
            self.synced = True

    # -- functional -----------------------------------------------------------

    @staticmethod
    def functional_plan():
        """(device, check, bundle); the old bundle shows what the checks can tell."""
        plan = [("iphone", c, "new") for c in checks.ALL]
        plan += [("iphone", c, "old") for c in COMPARED + CONTROLS]
        # Last on its device: it replaces the library that the others read. The old
        # bundle shows the defect.
        plan += [("iphone", large_library, side) for side in ("new", "old")]
        return plan + [("ipad", c, "new") for c in checks.ALL]

    def functional_names(self):
        return [f"{k}/{side}/{c.__name__}" for k, c, side in self.functional_plan()]

    def functional(self):
        plan = self.functional_plan()
        names = self.functional_names()
        self.retry_failed(names)
        side_in_use = None
        for (kind, check, side), name in zip(plan, names):
            if name in self.state.results:
                continue
            sound = check in checks.SOUND
            # On the sandbox VM the first playback of a call may still settle it.
            if sound and self.silent() and self.sound_is_settled():
                self.skip(name, self.silent())
                continue
            self.clock.need(LONG_CHECKS.get(check.__name__, CHECK), name)
            fresh = not (self.device and self.device.kind == kind)
            self.reserve = LONG_CHECKS.get(check.__name__, CHECK)
            self.open_device(kind)
            if sound and self.silent():
                self.skip(name, self.silent())
                if fresh:
                    side_in_use = None
                continue
            self.clock.need(LONG_CHECKS.get(check.__name__, CHECK) - 20, name)
            if fresh or side_in_use != side:
                self.use(side)
                self.settle()
                side_in_use = side
            self.judge(name, lambda c=check: c(self.page, self.backend))
        self.tally(names)

    def skip(self, name, reason):
        """The Mac, not the reader, is why this cannot be decided."""
        self.report.say(f"{name}: skipped: {reason}")
        self.state.put(
            name, {"verdict": "skipped", "remark": reason, "seconds": 0, "host": True}
        )

    def judge(self, name, function):
        """Run one check and keep its verdict."""
        self.report.step(name)
        begun, load = time.monotonic(), round(os.getloadavg()[0], 1)
        if self.device:
            self.device.web_start = None
        try:
            verdict, remark = "passed", function()
        except checks.Unclear as problem:
            verdict, remark = "skipped", str(problem)
        except devices.Blocked as problem:
            if problem.host:
                self.report.say(str(problem))
                self.blame(name, begun)
                self.fell_silent(problem.host)
                self.skip(name, problem.host)
                self.relaunch()
                return "skipped"
            verdict, remark = "failed", str(problem)
        except (AssertionError, Missing, devices.NotUp) as problem:
            verdict, remark = "failed", str(problem)
        except (RuntimeError, OSError, ValueError, KeyError, TypeError) as problem:
            verdict, remark = "failed", f"harness: {problem}"
            self.report.say(traceback.format_exc())
        seconds = round(time.monotonic() - begun, 1)
        self.report.say(f"{name}: {verdict} in {seconds} s, load {load} at its start: {remark}")
        if verdict != "passed":
            self.report.shot(self.device, f"{name}-{verdict}")
        result = {"verdict": verdict, "remark": remark, "seconds": seconds, "load": load}
        if verdict == "failed":
            reason = self.blame(name, begun)
            if reason:
                self.report.say(f"{name}: undecided: {reason}")
                result.update(
                    verdict="skipped", stalled=True, remark=f"{reason}; seen: {remark}"
                )
        self.state.put(name, result)
        if verdict == "failed":
            self.relaunch()
        return result["verdict"]

    def relaunch(self):
        """Leave a clean page for the next check."""
        if not self.page:
            return
        try:
            self.page.launch()
        except (RuntimeError, Missing) as problem:
            self.report.say(f"relaunch: {problem}")

    def retry_failed(self, names):
        """A call after a completed one repeats what failed or lacked sound, openly."""
        if not all(name in self.state.results for name in names):
            return
        for name in names:
            result = self.state.results[name]
            if result.get("stalled"):
                self.state.data.setdefault("undecided", []).append(
                    f"{name}: {result['remark']}"
                )
                del self.state.results[name]
            elif result.get("host"):
                self.try_sound_again()
                del self.state.results[name]
            elif result["verdict"] == "failed" and "/old/" not in name:
                self.state.data["earlier"].append(f"{name}: {result['remark']}")
                del self.state.results[name]
        self.state.save()

    def tally(self, names):
        """Count what is known; the suite is complete when nothing is missing."""
        counts = {"passed": 0, "failed": 0, "skipped": 0}
        compared = [check.__name__ for check in COMPARED]
        for name in names:
            result = self.state.results.get(name)
            if not result:
                continue
            if result.get("stalled"):
                self.undecided = True
                counts["skipped"] += "/old/" not in name
                self.report.note(f"UNDECIDED {name}: {result['remark']}")
                continue
            if name.split("/")[-1] in compared and "/old/" in name:
                self.report.note(f"old bundle, {name} {result['verdict']}: {result['remark']}")
                continue
            if "/old/" in name:
                seen = {
                    "failed": "shows the known defect",
                    "passed": "is CLEAN, so this check proved little",
                }.get(result["verdict"], "is undecided")
                self.report.note(f"control {name} {seen}: {result['remark']}")
                continue
            counts[result["verdict"]] += 1
            prefix = "" if result["verdict"] == "passed" else result["verdict"].upper() + " "
            self.report.note(f"{prefix}{name}: {result['remark']}")
        for line in self.state.data["earlier"]:
            self.report.note(f"earlier attempt failed: {line}")
        for line in self.state.data.get("undecided", []):
            self.report.note(f"earlier attempt undecided: {line}")
        self.report.raw(f"{self.suite}.json", self.state.data)
        self.report.data.update({f"tests_{k}": v for k, v in counts.items()})
        # What the Mac kept from being decided is still to do.
        self.report.data["complete"] = (
            all(n in self.state.results for n in names) and not self.undecided
        )
        self.report.data["ok"] = self.report.data["complete"] and not counts["failed"]

    # -- update ---------------------------------------------------------------

    def update(self):
        names = [
            "prepare the old app", "interrupted download", "update to the new bundle",
            "back to the old bundle", "update again", "cold start after the update",
            "playback through the updates",
        ]  # fmt: skip
        # The story only makes sense in one piece, so every call tells it from the
        # start. How it ended before stays in the state and in the notes.
        stories = self.state.data.setdefault("stories", [])
        if self.state.results:  # stopped by a signal
            stories.append({"at": "?", "end": "stopped"})
        if any(story["end"] == "passed without playback" for story in stories[-1:]):
            self.try_sound_again()
        self.state.results.clear()
        self.state.save()
        for number, story in enumerate(stories, 1):
            if not story["end"].startswith("passed"):
                self.report.note(
                    f"earlier update story {number} at {story['at']}: {story['end']}"
                )
        self.clock.need(UPDATE, "the update story")
        self.reserve = UPDATE - 80
        self.open_device("iphone")
        self.clock.need(UPDATE - 90, "the update story")
        # What an earlier run listened to is on the server, and a fresh app loads it.
        self.device.terminate()
        self.backend.forget_reader()
        self.install()
        marker = os.path.join(self.cache, "state", "installed-iphone")
        if os.path.exists(marker):
            os.unlink(marker)  # the next suite starts from a clean app again

        def record(name, function):
            broken = next(
                (r for r in self.state.results.values()
                 if r["verdict"] == "failed" or r.get("host") or r.get("stalled")),
                None,
            )  # fmt: skip
            if broken:
                end = "failed" if broken["verdict"] == "failed" else "is undecided"
                self.state.put(
                    name,
                    {"verdict": "skipped", "remark": f"an earlier part {end}", "seconds": 0},
                )
                return
            self.clock.need(20, name)
            self.judge(name, function)

        story = checks.Update(
            self.page, self.backend, self.old, self.new, record, self.silent()
        )
        try:
            story.run()
        except OutOfBudget as reason:
            self.end_story(stories, f"out of budget at {reason}")
            raise
        finally:
            if story.silent and not self.silent():
                self.fell_silent(story.silent)
        self.report.shot(self.device, "after-the-update")
        self.tally(names)
        self.end_story(stories, self.story_end())
        passed = sum(1 for one in stories if one["end"] == "passed")
        self.report.note(f"the update story passed completely {passed} of {len(stories)} times")
        self.report.raw("update.json", self.state.data)

    def end_story(self, stories, end):
        stories.append({"at": time.strftime("%Y-%m-%d %H:%M"), "end": end,
                        "parts": dict(self.state.results)})  # fmt: skip
        self.state.results.clear()
        self.state.save()

    def story_end(self):
        """How the story just told ended, in words."""
        results = self.state.results
        for name, result in results.items():
            if result.get("stalled"):
                return f"undecided at {name}: {result['remark']}"
            if result["verdict"] == "failed":
                return f"failed at {name}: {result['remark']}"
        whole = all(result["verdict"] == "passed" for result in results.values())
        return "passed" if whole else "passed without playback"

    # -- perf -----------------------------------------------------------------

    def perf_units(self, runs_for):
        for kind, load, cases, runs in perf.PLANS:
            most = max(runs_for(kind, load, case, runs) for case in cases)
            for run in range(1, most + 1):
                order = ("old", "new") if run % 2 else ("new", "old")
                for side in order:
                    wanted = [c for c in cases if run <= runs_for(kind, load, c, runs)]
                    yield kind, load, side, run, wanted

    def perf(self):
        results = self.state.results
        extra = self.state.data.setdefault("extra_runs", {})

        def runs_for(kind, load, case, runs):
            return min(MAX_RUNS, runs + extra.get(f"{kind} {load} {case}", 0))

        def missing():
            return [
                (kind, load, side, run, case)
                for kind, load, side, run, cases in self.perf_units(runs_for)
                for case in cases
                if f"{kind}/{load}/{case}/{side}/{run}" not in results
            ]

        if not missing():
            for name in [n for n, r in results.items() if r.get("skipped")]:
                self.try_sound_again()
                del results[name]
        if not missing():
            # A call after a completed failure adds runs to the failed cases.
            _, failures, _ = perf.compare(results)
            for where in {failure.split(":")[0] for failure in failures}:
                extra[where] = extra.get(where, 0) + 2
            self.state.save()
        try:
            for kind, load, side, run, cases in self.perf_units(runs_for):
                todo = [
                    c for c in cases if f"{kind}/{load}/{c}/{side}/{run}" not in results
                ]
                if todo:
                    self.perf_group(kind, load, side, run, todo)
        finally:
            self.perf_verdict(not missing())

    def perf_group(self, kind, load, side, run, cases):
        self.clock.need(perf.SLOWEST_CASE + 30, f"{kind} {load} {side} run {run}")
        self.reserve = perf.SLOWEST_CASE + 30
        self.open_device(kind)
        self.clock.need(perf.SLOWEST_CASE + 20, f"{kind} {load} {side} run {run}")
        stop = threading.Event()
        publisher = None
        if load == "load":
            self.backend.origin.rate = SYNC_RATE
            self.install()  # an empty replica, so that synchronizing takes long
        try:
            self.use(side)
            if load == "load":
                publisher = threading.Thread(target=self.publish, args=(stop,), daemon=True)
                publisher.start()
            else:
                self.settle()
            for case in cases:
                name = f"{kind}/{load}/{case}/{side}/{run}"
                self.clock.need(perf.SLOWEST_CASE, name)
                self.report.step(name)
                silent = case in perf.SOUND and self.silent()
                if silent:
                    self.state.put(name, perf.skipped(silent))
                else:
                    self.perf_case(name, case, load)
        finally:
            stop.set()
            if publisher:
                publisher.join(30)
            self.backend.origin.rate = 0

    def perf_case(self, name, case, load):
        # What broke while measuring; a repeat must not hide it, nor may a later call.
        kept = self.state.data.setdefault("lost", {})
        lost = kept.setdefault(name, [])
        for attempt in (1, 2):
            mark, since = time.time(), time.monotonic()
            self.device.web_start = None
            try:
                result = perf.measure(self.page, case)
            except devices.Blocked as problem:
                self.report.say(f"{name}: {problem}")
                if problem.host:
                    self.fell_silent(problem.host)
                    self.state.put(name, perf.skipped(problem.host))
                    self.relaunch()
                    return
                result = perf.broken(problem)
            except (Missing, RuntimeError, OSError, ValueError) as problem:
                self.report.say(f"{name}: {problem}")
                result = perf.broken(problem)
            result["lost"] = lost
            result["load_average"] = round(os.getloadavg()[0], 1)
            result["content_requests"] = sum(
                1 for when, _, t in self.backend.origin.requests if when > mark and "/api/blob" in t
            )
            if not result.get("error"):
                break
            self.report.shot(self.device, name)
            reason = self.blame(name, since)
            if reason:
                self.undecided = True
                self.report.note(f"UNDECIDED {name}: {reason}; seen: {result['error']}")
                self.state.data.setdefault("undecided", []).append(f"{name}: {reason}")
                self.state.save()
                self.relaunch()
                return
            self.state.data["earlier"].append(f"{name}: {result['error']}")
            if not result["error"].startswith("set-up"):
                lost.append(result["error"])
            self.state.save()
            self.page.launch()
        kept.pop(name, None)
        self.state.put(name, result)
        self.report.say(
            f"{name}: frames {result['frames']} loops {result['loops']} "
            f"p95 {result['p95']} p99 {result['p99']} max {result['max']} "
            f">50 {result['over50']} {result.get('error', '')}"
        )

    def publish(self, stop):
        """Deploy changed content again and again, as an active library does."""
        revision = 0
        while not stop.is_set():
            revision += 1
            try:
                library.publish(self.backend.library, revision)
                self.backend.sync("--no-audio")
            except (OSError, subprocess.CalledProcessError) as problem:
                self.report.say(f"publish: {problem}")
            stop.wait(3)

    def perf_verdict(self, complete):
        rows, failures, remarks = perf.compare(self.state.results)
        mute = {
            tuple(name.split("/")[:3]): r["skipped"]
            for name, r in self.state.results.items()
            if r.get("skipped")
        }
        for where, reason in mute.items():
            self.report.note(f"SKIPPED {' '.join(where)}: {reason}")
        self.report.raw("perf.json", {"rows": rows, "runs": self.state.data})
        with open(os.path.join(self.out, "perf-table.log"), "w", encoding="utf-8") as out:
            out.write(perf.table(rows))
        counted = [r for r in rows if min(r["old"]["runs"], r["new"]["runs"]) >= 2]
        bad = {failure.split(":")[0] for failure in failures}
        if complete:
            for failure in failures:
                self.report.note(f"FAILED {failure}")
        for row in rows:
            if row["case"] == "idle" and row["old"]["runs"] and row["old"]["p95"] > 20:
                self.report.note(
                    f"{row['device']} idles at p95 {row['old']['p95']:.0f} ms: this Mac "
                    "does not hold 60 frames per second, so read the numbers as relative"
                )
            if row["load"] == "load" and row["new"]["runs"]:
                busy = [
                    r["content_requests"]
                    for key, r in self.state.results.items()
                    if key.startswith(f"{row['device']}/load/{row['case']}/")
                ]
                if not any(busy):
                    self.report.note(f"no sync traffic during {row['device']} {row['case']}")
        for line in self.state.data["earlier"]:
            self.report.note(f"attempt failed: {line}")
        for line in self.state.data.get("undecided", []):
            self.report.note(f"earlier attempt undecided: {line}")
        for remark in remarks:
            self.report.note(f"remark: {remark}")
        self.report.note(
            f"openclose waits {perf.SHELF_REST} s on the shelf before it taps: perf does not "
            "judge a quick tap; shelf_return and tap_window of functional do"
        )
        self.report.note(f"{len(self.state.results)} measured runs; table in perf-table.log")
        self.report.data.update(
            tests_passed=max(0, len(counted) - len(bad)) if complete else len(counted),
            tests_failed=len(bad) if complete else 0,
            tests_skipped=len(mute),
            complete=complete,
            ok=complete and not failures,
        )

    # -- the whole call -------------------------------------------------------

    def run(self):
        self.build()
        begun = time.monotonic()
        try:
            self.watch.start()
            self.tidy()
            self.keep_awake(self.look("start"))
            {"functional": self.functional, "update": self.update, "perf": self.perf}[
                self.suite
            ]()
        except (OutOfBudget, Stopped):
            if self.suite == "functional":
                self.tally(self.functional_names())
            raise
        except Exception as problem:  # outside a check: the set-up broke
            step = self.report.data["step"]
            reason = self.blame(step, self.report.step_begun)
            seen = f"{step}: {type(problem).__name__}: {problem}"
            if self.suite == "functional":
                self.tally(self.functional_names())
            # The next call goes on from here; it must still name this.
            if not reason:
                self.state.data["earlier"].append(seen)
                self.state.save()
                raise
            self.state.data.setdefault("undecided", []).append(f"{seen}: {reason}")
            self.state.save()
            self.report.say(traceback.format_exc())
            self.report.note(f"UNDECIDED {step}: {reason}; seen: {problem}")
            self.undecided = True
        finally:
            self.report.data["test_ms"] = int((time.monotonic() - begun) * 1000)
            self.watch.stop()
            self.report.raw("mac.json", {"seen": self.seen, "load": self.watch.load})
        if self.undecided:
            # A failure that was decided counts, whatever the Mac did to the rest.
            self.report.note("undecided parts are repeated by the next call")
            self.report.data.update(ok=False, complete=False)
            return 1 if self.report.data["tests_failed"] else 2
        return 0 if self.report.data["ok"] else 1

    def stop(self):
        """Stop everything this call started. Never raises."""
        for action in (
            self.close_device,
            lambda: self.backend and self.backend.stop(),
            self.children.stop_all,
        ):
            try:
                action()
            except Exception as problem:
                self.report.say(f"cleanup: {problem}")


def parse(argv):
    parser = argparse.ArgumentParser(description="LiveView iOS Simulator gate")
    parser.add_argument(
        "--suite", required=True, choices=("probe", "functional", "perf", "update")
    )
    parser.add_argument("--out", required=True)
    parser.add_argument("--cache", required=True)
    parser.add_argument("--budget-s", type=float, default=720.0)
    arguments = parser.parse_args(argv)
    if arguments.budget_s < 60:
        parser.error("--budget-s must be at least 60")
    arguments.out = os.path.abspath(arguments.out)
    arguments.cache = os.path.abspath(arguments.cache)
    return arguments


def main(argv=None):
    clock_start = time.monotonic()
    arguments = parse(argv)
    os.makedirs(arguments.out, exist_ok=True)
    os.makedirs(arguments.cache, exist_ok=True)
    report = Report(arguments.out, arguments.suite)
    clock = Clock(arguments.budget_s - (time.monotonic() - clock_start))
    children = Children()
    gate = None

    def stop(number, _):
        # Cleaning up must finish: later signals are ignored.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        raise Stopped(signal.Signals(number).name)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    code = 1
    try:
        if arguments.suite == "probe":
            code = probe(report, arguments.cache)
        elif platform.system() != "Darwin":
            report.note("missing: this suite needs macOS with Xcode")
        else:
            with open(os.path.join(arguments.cache, "lock"), "w", encoding="utf-8") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                gate = Gate(arguments, report, clock, children)
                code = gate.run()
    except OutOfBudget as reason:
        report.note(f"out of budget at: {reason}; call again to continue")
        report.data.update(ok=False, complete=False)
        code = 2
    except Stopped as reason:
        report.note(f"stopped by {reason}; finished work is kept")
        report.data.update(ok=False, complete=False)
        code = 2
    except BlockingIOError:
        report.note("another gate call uses this cache")
    except Exception as problem:
        report.say(traceback.format_exc())
        report.note(f"{type(problem).__name__}: {problem}")
        report.data.update(ok=False)
    finally:
        if gate:
            gate.stop()
        else:
            children.stop_all()
        report.close()
    return code


if __name__ == "__main__":
    sys.exit(main())

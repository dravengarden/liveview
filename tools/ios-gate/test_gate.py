"""Tests of the gate's own logic. They need neither macOS nor a network."""
import contextlib
import hashlib
import io
import json
import os
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import types
import unittest
import urllib.error
import urllib.request
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import backend as backends  # noqa: E402
import build  # noqa: E402
import checks  # noqa: E402
import device  # noqa: E402
import gate  # noqa: E402
import hang  # noqa: E402
import large  # noqa: E402
import mac  # noqa: E402
import page  # noqa: E402
import perf  # noqa: E402
import prompt  # noqa: E402
import start  # noqa: E402
from proc import Children, OutOfBudget  # noqa: E402

REQUIRED = {
    "ok", "complete", "step", "tests_passed", "tests_failed", "tests_skipped",
    "build_ms", "test_ms", "notes",
}  # fmt: skip


def run_of(p95=17.0, p99=20.0, longest=30.0, over50=0, lost=(), late=0):
    return {
        "frames": 600, "loops": 4, "p50": 16.7, "p95": p95, "p99": p99,
        "max": longest, "over50": over50, "late": late, "gaps": [], "lost": list(lost),
    }  # fmt: skip


def runs(old, new, case="shelf", count=3):
    return {
        f"iphone/quiet/{case}/{side}/{n}": dict(value)
        for side, value in (("old", old), ("new", new))
        for n in range(1, count + 1)
    }


ENGINE = shutil.which("bun") or shutil.which("node")


class Fixture(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        self.out = os.path.join(holder.name, "out")
        self.cache = os.path.join(holder.name, "cache")
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)
        for number in (signal.SIGTERM, signal.SIGINT):
            self.addCleanup(signal.signal, number, signal.getsignal(number))

    def arguments(self, suite="functional", budget=600):
        return [
            "--suite", suite, "--out", self.out, "--cache", self.cache,
            "--budget-s", str(budget),
        ]  # fmt: skip

    def result(self):
        with open(os.path.join(self.out, "gate.json"), encoding="utf-8") as source:
            data = json.load(source)
        self.assertLessEqual(REQUIRED, set(data))
        self.assertTrue(all(isinstance(n, str) and "\n" not in n for n in data["notes"]))
        return data

    def call(self, suite, body, budget=600):
        """Run main() with `body` in place of everything that needs a Mac."""

        def fake_build(self_):
            os.makedirs(os.path.join(self_.cache, "state"), exist_ok=True)
            self_.state = gate.State(os.path.join(self_.cache, "state", "s.json"), "key")
            self_.silence = gate.State(os.path.join(self_.cache, "state", "q.json"), "key")

        with mock.patch.object(gate.platform, "system", return_value="Darwin"), \
                mock.patch.object(gate.Gate, "build", fake_build), \
                mock.patch.multiple(gate.Gate, **body):  # fmt: skip
            code = gate.main(self.arguments(suite, budget))
        return code, self.result()


class Arguments(Fixture):
    def test_wrong_arguments_are_refused(self):
        for wrong in ([], ["--suite", "all"], self.arguments(budget=5)):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as stopped:
                    gate.parse(wrong)
            self.assertEqual(stopped.exception.code, 2)

    def test_paths_become_absolute(self):
        parsed = gate.parse(["--suite", "probe", "--out", "o", "--cache", "c"])
        self.assertTrue(os.path.isabs(parsed.out) and os.path.isabs(parsed.cache))


class StatusBar(unittest.TestCase):
    """A tap on the status bar, on a page that is made up."""

    def judge(self, tops, native):
        page = mock.Mock(width=390)
        page.js.return_value = {"native": native, "touch": 0}
        tops = iter(tops)
        last = [None]

        def where():
            last[0] = next(tops, last[0])
            return last[0]

        clock = iter(range(1000))
        with mock.patch.object(checks.time, "sleep"), \
                mock.patch.object(checks.time, "monotonic", lambda: next(clock)):  # fmt: skip
            kept = checks.expect_top(page, "the shelf", where)
        page.tap_at.assert_called_with(195, 10)
        self.assertEqual(page.tap_at.call_count, kept + 1)
        return kept

    def test_a_page_that_goes_to_its_top_and_stays_passes(self):
        self.assertEqual(self.judge([900, 400, 0, 0], 1), 0)
        with self.assertRaisesRegex(AssertionError, "went back to 900 px"):
            self.judge([900, 0, 900], 1)

    def test_a_tap_without_effect_fails_and_says_where_it_ended(self):
        with self.assertRaisesRegex(AssertionError, "after 3 taps: iOS did not ask the shell"):
            self.judge([900], 0)
        with self.assertRaisesRegex(AssertionError, "after 1 taps: the page heard of it and stayed"):
            self.judge([900], 1)

    def test_a_tap_that_ipados_keeps_for_its_menu_bar_is_sent_again(self):
        self.assertEqual(self.judge([900] * 5 + [0, 0], 0), 1)


class LargeLibrary(unittest.TestCase):
    """What counts as a chapter that waits for an update."""

    def test_each_bundle_must_request_its_own_manifest(self):
        for path, side in [("/api/dag", "old"), ("/api/dag?body=2", "new"),
                           ("/api/root?body=2", None), ("/api/dag?body=20", None)]:
            with self.subTest(path=path), mock.patch.object(large, "ask", return_value=json.dumps([path])):
                for bundle in ("old", "new"):
                    self.assertEqual(large.requested_manifest(bundle), bundle == side)

    def test_a_single_slow_chapter_is_the_macs_and_two_are_the_updates(self):
        usual = [130, 140, 150, 400]
        self.assertIsNone(large.added(usual, [140, 150, 160, 1500]))
        self.assertEqual(large.added(usual, [140, 150, 600, 700]), 450)
        self.assertEqual(large.added(usual, [140, 150, 160, 2500]), 2100)


class Functional(Fixture):
    """The functional suite with its real plan, state and tally."""

    def body(self, verdicts, seconds=0.0):
        self.ran = []

        def judge(self_, name, _):
            self.ran.append(name)
            time.sleep(seconds)
            verdict = verdicts.get(name, "passed")
            self_.state.put(name, {"verdict": verdict, "remark": "r", "seconds": 0})

        return {"judge": judge, "open_device": lambda *_: None,
                "use": lambda *_: None, "settle": lambda *_: None}  # fmt: skip

    def test_everything_passes(self):
        code, data = self.call("functional", self.body({}))
        self.assertEqual((code, data["ok"], data["complete"]), (0, True, True))
        self.assertEqual(data["tests_passed"], 2 * len(checks.ALL) + 1)

    def test_a_failure_is_reported_first_and_repeated_by_the_next_call(self):
        name = "ipad/new/offline"
        code, data = self.call("functional", self.body({name: "failed"}))
        self.assertEqual((code, data["complete"], data["tests_failed"]), (1, True, 1))
        self.assertTrue(data["notes"][0].startswith(f"FAILED {name}"))
        code, data = self.call("functional", self.body({}))
        self.assertEqual((code, self.ran), (0, [name]))
        self.assertIn(f"earlier attempt failed: {name}: r", data["notes"])

    def test_the_old_bundle_only_informs(self):
        controls = {f"iphone/old/{c.__name__}": "failed" for c in gate.CONTROLS}
        code, data = self.call("functional", self.body(controls))
        self.assertEqual((code, data["tests_failed"]), (0, 0))
        self.assertTrue(any("shows the known defect" in n for n in data["notes"]))

    def test_out_of_budget_resumes_where_it_stopped(self):
        with mock.patch.multiple(gate, CLEANUP=0, CHECK=59.0, LONG_CHECKS={}):
            code, data = self.call("functional", self.body({}, 0.4), budget=60)
        first = list(self.ran)
        self.assertEqual((code, data["ok"], data["complete"]), (2, False, False))
        self.assertEqual(data["tests_passed"], len(first))
        self.assertTrue(data["notes"][0].startswith("out of budget"))
        code, _ = self.call("functional", self.body({}))
        self.assertEqual(code, 0)
        self.assertFalse(set(first) & set(self.ran))


class Calls(Fixture):
    def test_a_crash_is_a_failure_with_a_reason(self):
        def broken(_):
            raise ValueError("boom")

        code, data = self.call("perf", {"perf": broken})
        self.assertEqual((code, data["ok"]), (1, False))
        self.assertIn("ValueError: boom", data["notes"])

    def test_a_second_call_on_the_same_cache_is_refused(self):
        import fcntl

        os.makedirs(self.cache)
        with open(os.path.join(self.cache, "lock"), "w", encoding="utf-8") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            code, data = self.call("perf", {"perf": lambda _: None})
        self.assertEqual((code, data["ok"]), (1, False))

    def test_sigterm_stops_children_and_writes_the_result(self):
        script = f"""
import sys; sys.path.insert(0, {HERE!r})
import gate, time
gate.platform.system = lambda: "Darwin"
def build(self):
    log = open(self.out + "/x.log", "w")
    # A child with a child of its own, as xcodebuild has.
    self.children.start(["sh", "-c", "sleep 97 & echo $! ; wait"], log)
gate.Gate.build = build
gate.Gate.perf = lambda self: time.sleep(60)
sys.exit(gate.main({self.arguments("perf")!r}))
"""
        process = subprocess.Popen(
            [sys.executable, "-B", "-c", script], stdout=subprocess.DEVNULL
        )
        log = os.path.join(self.out, "x.log")
        deadline = time.monotonic() + 20
        while not (os.path.exists(log) and os.path.getsize(log)):
            self.assertLess(time.monotonic(), deadline, "the child did not start")
            time.sleep(0.05)
        with open(log, encoding="utf-8") as source:
            grandchild = int(source.read())
        process.send_signal(signal.SIGTERM)
        self.assertEqual(process.wait(20), 2)
        self.assertFalse(alive(grandchild))
        self.assertIn("stopped by SIGTERM; finished work is kept", self.result()["notes"])


def alive(pid):
    for _ in range(40):
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        time.sleep(0.05)  # init may still have to collect it
    return True


class Output(Fixture):
    def test_the_directory_stays_small(self):
        os.makedirs(self.out)
        report = gate.Report(self.out, "perf")
        for number in range(3):
            with open(os.path.join(self.out, f"{number}.json"), "wb") as out:
                out.write(b"x" * (1000 + number))
        with open(os.path.join(self.out, "a.log"), "wb") as out:
            out.write(b"y" * 5000 + b"end")
        with mock.patch.multiple(gate, MAX_OUT=3000, MAX_LOG=500):
            report.close()
        self.assertTrue(os.path.exists(report.path))
        self.assertFalse(os.path.exists(os.path.join(self.out, "2.json")))
        with open(os.path.join(self.out, "a.log"), "rb") as source:
            self.assertTrue(source.read().endswith(b"end"))

    def test_failures_survive_the_limit_of_notes(self):
        os.makedirs(self.out)
        report = gate.Report(self.out, "perf")
        for number in range(gate.MAX_NOTES + 5):
            report.note(f"line {number}")
        report.note("FAILED last")
        report.close()
        notes = self.result()["notes"]
        self.assertEqual((notes[0], len(notes)), ("FAILED last", gate.MAX_NOTES))


class Compare(unittest.TestCase):
    def failures(self, *arguments, **options):
        return perf.compare(runs(*arguments, **options))[1]

    def test_equal_runs_pass(self):
        self.assertEqual(self.failures(run_of(), run_of(p95=20.0, p99=33.0)), [])

    def test_slower_frames_fail(self):
        self.assertIn("p95", self.failures(run_of(), run_of(p95=34.0))[0])
        self.assertIn("p99", self.failures(run_of(), run_of(p99=60.0, longest=60.0))[0])

    def test_a_split_gap_is_a_remark_and_a_later_one_a_failure(self):
        old = run_of(longest=216.0, over50=4, late=730)
        split = run_of(p99=83.0, longest=166.0, over50=8, late=700)
        _, failures, remarks = perf.compare(runs(old, split))
        self.assertEqual(failures, [])
        self.assertTrue(any("not later" in remark for remark in remarks))
        self.assertTrue(self.failures(old, dict(split, late=800)))
        self.assertIn("late by", self.failures(old, dict(old, late=1200))[0])

    def test_a_longer_worst_gap_fails(self):
        self.assertIn("longest gap", self.failures(run_of(), run_of(longest=200.0))[0])

    def test_a_periodic_pattern_fails_even_if_the_old_bundle_has_it(self):
        both = run_of(over50=40)
        self.assertIn("per loop", self.failures(both, both, case="followlong")[0])

    def test_lost_steps_are_not_hidden_by_a_repeat(self):
        self.assertTrue(self.failures(run_of(), run_of(lost=["no sheet"])))
        self.assertEqual(self.failures(run_of(lost=["x"]), run_of(lost=["x"])), [])

    def test_too_few_runs_never_pass(self):
        self.assertIn("too few", self.failures(run_of(), run_of(), count=1)[0])


class Order(unittest.TestCase):
    def test_old_and_new_alternate_and_swap(self):
        units = list(gate.Gate.perf_units(None, lambda kind, load, case, count: count))
        for old, new in zip(units[::2], units[1::2]):
            self.assertEqual({old[2], new[2]}, {"old", "new"})
            self.assertEqual((old[0], old[1], old[3], old[4]), (new[0], new[1], new[3], new[4]))
        self.assertEqual([u[2] for u in units[:4]], ["old", "new", "new", "old"])


SAMPLE = """Analysis of sampling App (pid 7) every 1 millisecond
Call graph:
    1700 Thread_10   DispatchQueue_1: com.apple.main-thread  (serial)
    + 1700 start  (in dyld) + 100  [0x1]
    +   1700 NativeAudioController.load(_:)  (in App) + 40  [0x2]
    +     1690 -[AVAudioSession setActive:]  (in AudioSession) + 8  [0x3]
    +     ! 1690 mach_msg2_trap  (in libsystem_kernel.dylib) + 8  [0x4]
    +     10 other  (in App) + 1  [0x5]
    1700 Thread_11
    + 1700 worker  (in App) + 1  [0x6]
"""


NAMES = (
    "prepare the old app", "interrupted download", "update to the new bundle",
    "back to the old bundle", "update again", "cold start after the update",
    "playback through the updates",
)  # fmt: skip


class Hang(Fixture):
    def test_the_main_thread_is_named(self):
        self.assertEqual(
            hang.main_thread(SAMPLE),
            ["start", "NativeAudioController.load(_:)", "-[AVAudioSession setActive:]",
             "mach_msg2_trap"],
        )  # fmt: skip
        self.assertEqual(hang.main_thread("nothing"), [])

    def test_the_network_process_is_sampled_too(self):
        os.makedirs(self.out)
        listing = "\n".join(
            f"{pid} lume {state} 00:38 /x/CoreSimulator/com.apple.WebKit.{kind} {{}}"
            for pid, state, kind in ((7, "Ss", "WebContent"), (8, "Us", "Networking"))
        ) + "\n9 lume Ss 00:38 /Applications/Safari/com.apple.WebKit.Networking"
        seen = []
        with mock.patch.object(hang, "output", return_value=listing), \
                mock.patch.object(hang, "sampled", side_effect=lambda who, *_: seen.append(who) or ""):  # fmt: skip
            found, *_ = hang.report(
                os.path.join(self.out, "hang"), "udid", None, lambda _: True, lambda: 44.0
            )
        self.assertEqual(seen, ["7", "8"])
        self.assertIn("WebKit's Networking process 8 waits in the kernel", found)
        self.assertTrue(os.path.exists(os.path.join(self.out, "hang-network1-sample.log")))

    def test_a_silent_app_is_a_finding_and_not_a_harness_error(self):
        os.makedirs(self.out)
        phone = device.Device("iphone", self.cache, Children(), self.out)
        phone.launched = {"at": 0, "said": "app: 7", "refused": []}
        with mock.patch.object(device, "ask", side_effect=device.socket.timeout), \
                mock.patch.object(hang, "report", return_value=("main thread in x", None, None)):  # fmt: skip
            with self.assertRaisesRegex(device.Blocked, "/audio for 15 s; main thread in x"):
                phone.audio()

    def test_waits_end_with_the_budget(self):
        phone = device.Device("iphone", self.cache, Children(), self.out, lambda: 2.0)
        phone.launched = {"at": 0, "said": "app: 7", "refused": []}
        with mock.patch.object(device, "ask", side_effect=device.socket.timeout):
            for wait in (phone.audio, lambda: phone.touch("h"), phone.boot):
                with mock.patch.object(device, "simctl"), self.assertRaises(OutOfBudget):
                    wait()

    def test_the_main_thread_in_the_audio_libraries_is_recognised(self):
        self.assertTrue(hang.in_audio(SAMPLE))
        self.assertTrue(hang.in_audio(SAMPLE.replace("AudioSession)", "MediaToolbox)")))
        self.assertFalse(hang.in_audio(SAMPLE.replace("AudioSession)", "WebKit)")))
        self.assertFalse(hang.in_audio("[timed out]"))

    def test_a_question_before_the_first_start_is_the_gates_own_mistake(self):
        phone = device.Device("iphone", self.cache, Children(), self.out)
        with mock.patch.object(device, "ask") as asked:
            with self.assertRaisesRegex(RuntimeError, "before it had started the app"):
                phone.js("return 1")
        asked.assert_not_called()

    def absent(self, listing, listens="", crash=None):
        os.makedirs(self.out, exist_ok=True)
        reports = os.path.join(self.cache, "reports")
        os.makedirs(reports, exist_ok=True)
        launched = time.time() - 40
        for name, age in (("LiveView-old.ips", 3600), ("LiveView-new.ips", 10)):
            if crash:
                path = os.path.join(reports, name)
                with open(path, "w", encoding="utf-8") as out:
                    out.write(crash)
                os.utime(path, (time.time() - age,) * 2)

        def output(command, _):
            return {"ps": listing, "lsof": listens}.get(os.path.basename(command[0]), "")

        phone = device.Device("iphone", self.cache, Children(), self.out)
        phone.udid = "u"
        clock = iter(range(0, 10**6, 25))
        with mock.patch.object(hang, "output", output), mock.patch.object(hang, "CRASHES", reports), \
                mock.patch.object(hang, "sampled", return_value=SAMPLE), \
                mock.patch.object(device, "simctl", return_value="app: 7"), \
                mock.patch.object(device, "ask", side_effect=ConnectionRefusedError), \
                mock.patch.object(device, "time", mock.Mock(
                    monotonic=lambda: next(clock), sleep=lambda _: None, time=lambda: launched)):  # fmt: skip
            phone.launch()
            with self.assertRaises(device.NotUp) as raised:
                phone.js("return 1")
        return str(raised.exception)

    def test_an_app_that_never_opens_its_port_leaves_evidence(self):
        self.assertIn("process 7 is gone; port 4170 is not open; no crash report",
                      self.absent("8 lume S 00:38 /other"))  # fmt: skip
        crash = '{"name":"LiveView"}\n{"exception" : {"type":"EXC_CRASH","signal":"SIGABRT"}}'
        said = self.absent("8 lume S 00:38 /other", crash=crash)
        self.assertIn("launched 40 s ago (app: 7); process 7 is gone; port 4170 is not open", said)
        self.assertIn("CRASHED: LiveView-new.ips EXC_CRASH SIGABRT", said)
        for name in ("launch", "crash", "app-log"):
            self.assertTrue(os.path.exists(os.path.join(self.out, f"not-up-iphone-1-{name}.log")))

    def test_an_app_that_lives_without_an_answer_is_sampled(self):
        said = self.absent("7 lume Ss 00:38 /x/LiveView",
                           "LiveView 7 lume 8u IPv6 0x1 0t0 TCP *:4170 (LISTEN)")  # fmt: skip
        self.assertIn("process 7 is alive (Ss); port 4170 is open in LiveView 7", said)
        self.assertIn("main thread in mach_msg2_trap", said)

    def test_a_boot_cut_short_by_the_budget_is_not_a_failure(self):
        left = [50.0, 0.0]
        phone = device.Device("ipad", self.cache, Children(), self.out, lambda: left.pop(0))

        def slow(*arguments, **_):
            if arguments[0] == "bootstatus":
                raise subprocess.TimeoutExpired("simctl", 50)

        with mock.patch.object(device, "simctl", side_effect=slow):
            with self.assertRaises(OutOfBudget):
                phone.boot()


class LostTap(unittest.TestCase):
    def test_the_events_tell_where_a_tap_got_lost(self):
        before = [[1, "touchstart", ""], [2, "click", ""]]
        for later, story in (
            ([], "never reached the page"),
            (["touchstart", "touchend"], "no click"),
            (["touchstart", "touchcancel"], "cancelled"),
            (["touchstart", "touchend", "click"], "no book opened"),
        ):
            events = before + [[5, kind, ""] for kind in later]
            self.assertIn(story, checks.tap_story(events, 4))


def tap(delay, opened=True, popped=True, touch=None, seen=True, ready=40):
    return {"delay_ms": delay, "opened": opened, "popped": popped, "events": [],
            "touch_ms": delay if touch is None else touch, "ready_ms": ready,
            "seen": seen}  # fmt: skip


class TapWindow(unittest.TestCase):
    # Clock of the page; the last number is when the finger did it.
    SWIPE = [
        [1000, "touchstart", "3,400", 995], [1200, "touchend", "300,400", 1190],
        [1201, "native", "pop"], [1240, "native", "ready"],
    ]  # fmt: skip

    def test_a_tap_counts_from_the_lift_and_by_the_finger(self):
        events = [*self.SWIPE, [1500, "touchstart", "90,200", 1440], [1560, "click", "", 1550]]
        now = checks.tap_result(events, 1420, 25)
        self.assertEqual((now["ready_ms"], now["touch_ms"]), (50, 250))
        self.assertTrue(now["popped"] and now["seen"] and now["clicked"])

    def test_a_tap_that_the_page_never_saw_is_placed_by_when_it_was_sent(self):
        now = checks.tap_result(self.SWIPE, 1420, 25)
        self.assertEqual((now["seen"], now["touch_ms"]), (False, 255))
        self.assertIsNone(checks.tap_result(self.SWIPE, 1420, None)["touch_ms"])
        self.assertFalse(checks.tap_result(self.SWIPE[:2], 1420, 25)["popped"])
        self.assertEqual(checks.touch_lag(self.SWIPE, 980), 15)

    def test_only_a_loss_after_ready_fails(self):
        early = [tap(100, opened=False, ready=280), tap(200), tap(300), tap(400)]
        self.assertIn("lost 1 of 4 taps, 0 of them", checks.tap_verdict(early))
        with self.assertRaisesRegex(AssertionError, "100 ms: 1/1"):
            checks.tap_verdict([tap(100, opened=False), tap(200)])

    def test_without_ready_a_person_decides(self):
        self.assertIn("never ready", checks.tap_verdict([tap(100, opened=False, ready=None)]))
        with self.assertRaises(AssertionError):
            checks.tap_verdict([tap(200, opened=False, ready=None)])

    def test_a_round_off_time_decides_nothing(self):
        off = tap(250, opened=False, touch=18)
        self.assertIn("250 ms: not reached", checks.tap_verdict([off, tap(100), tap(200)]))
        with self.assertRaisesRegex(checks.Unclear, "250->18"):
            checks.tap_verdict([off, off, tap(100)])
        with self.assertRaises(checks.Unclear):
            checks.tap_verdict([tap(200, opened=False, popped=False)])

    def test_the_latency_holds_for_early_and_for_waiting_taps(self):
        # Sent and measured times of run-d13f8d22b1326f3c, asked for 50 and 400 ms.
        early = {"popped": True, "touch_ms": 214, "swipe": [744, 1361], "tap": [1361, 1630]}
        waiting = {"popped": True, "touch_ms": 405, "swipe": [754, 1373], "tap": [1561, 1832]}
        self.assertEqual(checks.latency([early]), -403)
        self.assertEqual(checks.latency([waiting]), -402)
        lost = {"popped": False, "touch_ms": None, "swipe": [0, 1], "tap": [2, 3]}
        self.assertEqual(checks.latency([lost]), checks.LATENCY)

    def test_every_delay_waits_until_the_swipe_is_finished(self):
        finished = 0.645  # seconds, the slowest swipe of that run
        for delay in checks.DELAYS:
            self.assertGreaterEqual(delay - checks.LATENCY / 1000, finished)

    def test_strokes_are_sent_together_and_their_times_come_back(self):
        phone = device.Device("iphone", self.id(), Children(), "")
        with mock.patch.object(device, "ask", return_value=b"ok 1000,1240 1490,1560\n") as ask:
            times = phone.gesture([(0, 3, 9), (0.2, 90, 9)], [(0.25, 5, 6), (0.3, 5, 6)])
        self.assertEqual(times, [(1000, 1240), (1490, 1560)])
        self.assertEqual(
            ask.call_args[0][1],
            b"g 0.000,3.0,9.0,0.200,90.0,9.0;0.250,5.0,6.0,0.300,5.0,6.0\n",
        )


class UpdateEvidence(unittest.TestCase):
    PAGE = {
        "entry": "lvsync://localhost/app/index-new.js", "booted": False, "stages": [],
        "code": ["loaded", 1], "origins": ["200 []", 3], "open": ["version 2", 1],
    }  # fmt: skip

    def verdict(self, page=None, native=None, manifest=1, files=(), served=()):
        server = {"manifest": manifest, "files": list(files), "served": list(served)}
        native = native or {"current": "index-old.js"}
        found = {"page": page or self.PAGE, "native": native, "server": server}
        return start.verdict(found, "index-new.js")

    def test_it_names_the_first_step_that_did_not_happen(self):
        old = dict(self.PAGE, entry="lvsync://localhost/app/index-old.js")
        self.assertIn("never asked", self.verdict(old, manifest=0))
        self.assertIn("not deliver b.js", self.verdict(old, files=["a.js", "b.js"], served=["a.js"]))
        self.assertIn("activated nothing", self.verdict(old, files=["a.js"], served=["a.js"]))
        self.assertIn("not replaced", self.verdict(old, native={"current": "index-new.js"}))
        self.assertIn("does not answer", self.verdict("Blocked: silent"))

    def test_it_names_what_a_loaded_reader_waits_for(self):
        self.assertIn("without an answer: nothing", self.verdict())
        stuck = dict(self.PAGE, stages=[["start", 9], ["remote", 12]], open=["NO ANSWER", 3000])
        said = self.verdict(stuck)
        self.assertIn("did not start; last stage: remote; without an answer: open", said)

    def test_it_lists_files_that_the_shell_misses(self):
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, "roots", "index_new_js"))
            os.makedirs(os.path.join(root, "files"))
            for name, text in (
                ("current", "index-new.js"), ("files/a.js", ""),
                ("roots/index_new_js/manifest.json", '{"assets": ["a.js", "b.js"]}'),
            ):  # fmt: skip
                with open(os.path.join(root, name), "w") as out:
                    out.write(text)
            found = start.native_state(root)
        self.assertEqual((found["missing"], found["index"]), (["b.js"], False))

    def story(self, version, ready=None, stages=()):
        """An update as `wait_version` sees it, with a page that reports `version`."""
        page = mock.Mock()
        page.ready.side_effect = ready
        page.js.return_value = list(stages)
        update = checks.Update(page, mock.Mock(), None, None, None)
        with mock.patch.object(checks, "running_version", side_effect=version), \
                mock.patch.object(start, "examine", return_value="why"):
            return update.wait_version(types.SimpleNamespace(version="index-new.js"), "update", 0)

    def test_an_update_says_whether_it_did_not_arrive_or_did_not_start(self):
        with self.assertRaisesRegex(AssertionError, "still not on index-new.js.*why"):
            self.story(lambda _: "index-old.js")
        with self.assertRaisesRegex(AssertionError, "was loaded .* did not start .*why"):
            self.story(lambda _: "index-new.js", checks.Missing("the reader did not start"))
        with self.assertRaisesRegex(AssertionError, "without its library: why"):
            self.story(lambda _: "index-new.js", stages=[["without-replica", 8000]])
        with self.assertRaises(device.Blocked):
            self.story(device.Blocked("silent"))
        self.assertLess(self.story(lambda _: "index-new.js", stages=[["replica", 90]]), 1)


class FirstPaint(unittest.TestCase):
    """The page's record of a cold start, without a page."""

    def check(self, *frames):
        dark = "rgb(1, 1, 1)"
        base = {"shelf": False, "background": dark, "size": "16px"}

        def js(body):
            found = [dict(base, t=n, **f) for n, f in enumerate(frames)]
            return ({"frames": found, "stages": [], "pace": {"longest": 9, "at": 1}}
                    if "boot" in body else "16px" if "fontSize" in body else dark)  # fmt: skip

        page = mock.Mock(js=js, side="new")
        with mock.patch.object(checks.time, "sleep"):
            return checks.first_paint(page, None)

    def test_the_covered_page_may_be_bare(self):
        clear = {"splash": True, "app": False, "background": "rgba(0, 0, 0, 0)"}
        self.assertIn("dark", self.check(clear, {"splash": False, "app": True}))

    def test_what_a_person_sees_is_judged(self):
        splash, app = {"splash": True, "app": False}, {"splash": False, "app": True}
        with self.assertRaisesRegex(AssertionError, "early frame"):
            self.check(splash, dict(app, background="rgba(0, 0, 0, 0)"), app)
        with self.assertRaisesRegex(AssertionError, "neither the splash"):
            self.check(splash, {"splash": False, "app": False}, app)


BUSY = {"seconds": 5.2, "idle": 12.0, "load": 113.4, "late_s": 0.0, "program_s": 0.15,
        "disk_mb": 40.0, "busiest": [["mds_stores", 3.1], ["WebContent", 0.9]]}  # fmt: skip


def cold(shelf, stages=(), counted=True, at=0, mac=None):
    frame = {"splash": False, "shelf": False}
    return {
        "frames": [dict(frame, t=30, app=False), dict(frame, t=shelf - 80, app=True),
                   dict(frame, t=shelf, app=True, shelf=True)],
        "stages": list(stages), "pace": {"frames": 9, "longest": 40, "at": 60},
        "page": 10, "entry": 50, "counted": counted, "at": 1798091900000 + at,
        "asked": 1798091899000 + at, "mac": mac or dict(BUSY, idle=70.0),
    }  # fmt: skip


class ColdStart(unittest.TestCase):
    def test_a_slow_start_names_its_stage(self):
        marks = [["start", 100], ["remote", 2110], ["replica", 2200], ["render", 2210]]
        said = start.slowest(cold(2400, marks))
        self.assertIn("longest step 2010 ms until mark remote", said)
        self.assertIn("without a frame 40 ms at 60 ms", said)
        self.assertIn("until the reader's first frame", start.slowest(cold(500)))

    OLD = [cold(t) for t in (480, 500, 520)]

    def test_a_slow_median_fails(self):
        # The start before the counted ones changes no median.
        new = [cold(9000, counted=False)] + [cold(801) for _ in range(3)]
        with self.assertRaisesRegex(AssertionError, "801 ms new, 500 ms old .*limit 800 ms"):
            checks.cold_story({"old": self.OLD, "new": new})
        checks.cold_story({"old": self.OLD, "new": [cold(800) for _ in range(3)]})

    def test_slow_starts_are_counted_for_each_version_and_explained(self):
        new = [cold(3000, counted=False, at=1), cold(700), cold(4551, at=9000, mac=BUSY), cold(690)]
        said = checks.cold_story({"old": self.OLD + [cold(1573, at=4000)], "new": new})
        self.assertIn("slow starts, over 1510 ms: new 1 of 3, old 1 of 4", said)
        # In the order in which they happened, whichever version it was.
        order = [said.index(f"{one} ms at ") for one in ("new 3000", "old 1573", "new 4551")]
        self.assertEqual(order, sorted(order))
        self.assertRegex(said, r"new 3000 ms at \d\d:\d\d:\d\d \(not counted\)")
        self.assertRegex(said, r"new 4551 ms at \d\d:\d\d:\d\d: longest step")
        self.assertIn("1000 ms from asking for the app to its page; the Mac in these 5.2 s: "
                      "12 % idle, load 113.4, clock 0.0 s late, disk 40.0 MB, "
                      "CPU time: mds_stores 3.1 s, WebContent 0.9 s", said)  # fmt: skip
        self.assertIn("during the other starts the Mac was 70 % idle", said)

    def start(self, **page):
        page = mock.Mock(js=lambda _: cold(500), follow_mac=lambda: lambda: BUSY, **page)
        with mock.patch.object(checks.time, "sleep"):
            try:
                checks.cold_start(page, None)
            except checks.Missing:
                pass
        return page, page.save.call_args[0][1]

    def test_the_versions_alternate_with_every_start_and_the_new_one_stays(self):
        page, seen = self.start()
        sides = [call[0][0] for call in page.swap.call_args_list]
        self.assertEqual(sides, ["old", "new"] * (checks.STARTS + 1) + ["new"])
        self.assertEqual(page.launch.call_count, len(sides))
        self.assertEqual([r["mac"] for r in seen["new"]], [BUSY] * (checks.STARTS + 1))

    def test_a_start_that_never_shows_the_shelf_is_kept_as_evidence(self):
        _, seen = self.start(wait=mock.Mock(side_effect=checks.Missing("the shelf")))
        self.assertEqual((len(seen["old"]), seen["old"][0]["mac"]), (1, BUSY))


class Usage(unittest.TestCase):
    """What the Mac did between two looks."""

    def look(self, ps, disk, ticks):
        disks = f"              disk0               disk4\n    KB/t xfrs   MB     KB/t xfrs   MB\n{disk}"
        with mock.patch.object(mac, "ask", side_effect=lambda c, **_: ps if "/ps" in c[0] else disks), \
                mock.patch.object(mac, "ticks", return_value=ticks):  # fmt: skip
            return mac.usage()

    def test_the_busiest_programs_the_disk_and_the_idle_time(self):
        before = self.look(
            "    1 1:02.50 /sbin/launchd\n   70 0:10.00 /usr/libexec/logd\n   90 9:00.00 /bin/gone",
            "   20.1 1000 19.50   4.0 10 1.00", (2**32 - 100, 50),
        )  # fmt: skip
        after = self.look(
            "    1 1:02.50 /sbin/launchd\n   70 0:13.50 /usr/libexec/logd\n"
            "   90 0:01.00 /A B/New One\n   95 1:00:02.00 /x/WebContent",
            "   20.1 1400 27.50   4.0 12 1.50", (300, 90),
        )  # fmt: skip
        found = mac.spent(before, after)
        self.assertEqual(
            found["busiest"], [("WebContent", 3602.0), ("logd", 3.5), ("New One", 1.0)]
        )
        self.assertEqual((found["idle"], found["disk_mb"]), (10.0, 8.5))

    def test_a_mac_that_does_not_say_is_no_error(self):
        silent = self.look("[no answer in 8 s]", "[no answer in 8 s]", None)
        found = mac.spent(silent, silent)
        self.assertEqual((found["idle"], found["disk_mb"], found["busiest"]), (None, None, []))
        watch = mock.Mock(worst=lambda _: (0.0, 0.1))
        with mock.patch.object(mac, "ask", return_value="[nothing]"):
            self.assertIn("CPU time: ", checks.spent(mac.follow(watch)()))


class Focus(unittest.TestCase):
    """What took the focus from the search field."""

    TAP = [[1000, "touchstart", "input", "874/874/0/0"], [1050, "focusin", "input", "874/874/0/0"]]

    def test_the_events_name_what_took_it(self):
        out = [1500, "focusout", "input", "546/546/0/0"]
        for later, said in (
            ([], None),
            ([out], "WebKit or iOS took the focus after 450 ms at 874/874/0/0 > 546/546/0/0"),
            ([[1400, "sizes", "874/546/0/0"], [1499, "blur()", "input; apply"], out],
             "the reader called blur() after 450 ms at 874/874/0/0 > 874/546/0/0 > 546/546/0/0"),
            ([out, [1501, "removed", "the search field"]], "removed from the page"),
            ([[1400, "touchstart", "button", ""], out], "another touch"),
        ):  # fmt: skip
            story = checks.focus_story(self.TAP + later)
            self.assertTrue(story is None if said is None else story.startswith(said), story)
        self.assertEqual(checks.focus_story([]), "the tap never arrived")
        self.assertEqual(checks.focus_story(self.TAP[:1]), "never focused")

    def search(self, lose=(), shown=True, never=()):
        """Tap the search with a page that loses the focus or the tap in some rounds."""
        turn = [-1]
        view = {"height": 546, "top": 0, "inner": 546, "scroll": 0}
        gone = [[1100, "blur()", "input", ""], [1101, "focusout", "input", "546/546/0/0"]]

        def js(body):
            if "events = []" in body:
                turn[0] += 1
            lost = turn[0] in lose or turn[0] in never
            if body == checks.KEYBOARD:
                return dict(view, field=None if lost else [470, 510])
            if body == "return __gateFocus.events":
                if turn[0] in never:
                    return []
                return self.TAP + gone if lost else self.TAP
            return "memory" if "value" in body else 874

        def wait(condition, *_):
            if "<" in condition and (not shown or turn[0] in never):
                raise checks.Missing(condition)

        page = mock.Mock(js=js, wait=wait, side="new")
        with mock.patch.object(checks.time, "sleep"):
            return checks.keyboard(page, None)

    def test_every_loss_counts(self):
        self.assertIn("kept the focus after 20 of 20 taps", self.search())
        with self.assertRaisesRegex(AssertionError, "after 2 of 20 taps: the reader called blur.*1.0 s after"):
            self.search(lose=(3, 7))
        # Lost before the gate saw a keyboard: still a loss, not a missing keyboard.
        with self.assertRaisesRegex(AssertionError, "20 of 20"):
            self.search(lose=range(20), shown=False)
        with self.assertRaises(checks.Unclear):
            self.search(shown=False)

    def test_only_a_tap_right_after_the_keyboard_may_never_arrive(self):
        # Even turns come 0.3 s after the keyboard had closed, odd ones 1.0 s after.
        said = self.search(never=(4, 8))
        self.assertIn("kept the focus after 18 of 20 taps; 2 of 9 taps 0.3 s after", said)
        self.assertIn("0 of 9 taps 0.3 s after", self.search())
        with self.assertRaisesRegex(AssertionError, "after 1 of 20 taps: the tap never arrived .1.0 s"
                                    ".*not counted: 1 of 9"):  # fmt: skip
            self.search(never=(4, 5))
        # There was no keyboard before the first tap.
        with self.assertRaisesRegex(AssertionError, "after 1 of 20 taps: the tap never arrived;"):
            self.search(never=(0,))
        # The reader's own blur() fails after either pause.
        for turn in (4, 5):
            with self.assertRaisesRegex(AssertionError, "after 1 of 20 taps: the reader called blur"):
                self.search(lose=(turn,), never=(8,))


class Silence(Fixture):
    """A Mac that cannot play is no failure of the reader, and never a pass."""

    def body(self, host):
        self.tried = []

        def playback_sheet(*_):
            self.tried.append("sheet")
            raise device.Blocked("no answer", host)

        def shelf(*_):
            self.tried.append("shelf")
            return "fine"

        plan = [("iphone", playback_sheet, "new"), ("iphone", shelf, "new"),
                ("ipad", playback_sheet, "new")]  # fmt: skip
        patch = mock.patch.object(checks, "SOUND", (playback_sheet,))
        patch.start()
        self.addCleanup(patch.stop)

        return {"functional_plan": staticmethod(lambda: plan), "open_device": lambda *_: None, "use": lambda *_: None,
                "settle": lambda *_: None}  # fmt: skip

    def test_the_mac_is_blamed_once_and_tried_again_by_the_next_call(self):
        body = self.body("nobody answers")
        code, data = self.call("functional", body)
        self.assertEqual((code, self.tried), (0, ["sheet", "shelf"]))
        self.assertEqual((data["tests_passed"], data["tests_skipped"]), (1, 2))
        self.assertTrue(data["notes"][0].startswith("SKIPPED"))
        self.tried.clear()
        self.call("functional", body)
        self.assertEqual(self.tried, ["sheet"])

    def test_a_silent_app_without_that_cause_fails(self):
        code, data = self.call("functional", self.body(None))
        self.assertEqual((code, data["tests_failed"]), (1, 2))

    def test_only_coreaudiod_waiting_for_an_answer_is_such_a_cause(self):
        for sample, blamed in (("+ 1 TCCAccessRequest  (in TCC)", True), ("+ 1 idle", False)):
            os.makedirs(self.out, exist_ok=True)
            with mock.patch.object(hang, "output", return_value=""), \
                    mock.patch.object(hang, "coreaudiod", return_value=sample), \
                    mock.patch.object(hang.time, "sleep"):  # fmt: skip
                _, host, _ = hang.report(
                    os.path.join(self.out, "h"), "u", None, lambda path: True, lambda: 99
                )
            self.assertEqual(bool(host), blamed)

    def test_an_open_question_in_the_log_of_tccd_is_such_a_cause_too(self):
        asked = ("16:42 Df tccd[4] AUTHREQ_PROMPTING: msgID=217.97, "
                 "service=kTCCServiceMicrophone, subject=x")  # fmt: skip
        other = "16:43 Df tccd[4] AUTHREQ_RESULT: msgID=217.98, authValue=1"
        answer = "16:43 Df tccd[4] AUTHREQ_RESULT: msgID=217.97, authValue=0"
        self.assertTrue(hang.unanswered(f"{asked}\n{other}"))
        self.assertFalse(hang.unanswered(f"{asked}\n{answer}"))
        self.assertFalse(hang.unanswered(asked.replace("Microphone", "Camera")))
        os.makedirs(self.out)
        with mock.patch.object(hang, "output", return_value=asked), \
                mock.patch.object(hang, "coreaudiod", return_value="[timed out]"):  # fmt: skip
            _, host, _ = hang.report(
                os.path.join(self.out, "h"), "u", None, lambda path: True, lambda: 99
            )
        self.assertEqual(host, hang.NO_ANSWER)

    def test_playback_cases_without_sound_are_skipped_and_others_still_judged(self):
        results = runs(perf.skipped("why"), perf.skipped("why"), case="psheet")
        self.assertEqual(perf.compare(results)[1], [])
        self.assertTrue(perf.compare(runs(perf.broken("x"), run_of()))[1])


ASKS = "\u201cSimulatorTrampoline.xpc\u201d would like to access the Microphone."
PROMPTING = ("16:42 Df tccd[4] AUTHREQ_PROMPTING: msgID=217.97, service=kTCCServiceMicrophone, "
             "subject=Sub:{com.apple.CoreSimulator.SimulatorTrampoline}Resp:{x}")  # fmt: skip
RESULT = "16:43 Df tccd[4] AUTHREQ_RESULT: msgID=217.97, authValue=0, authReason=2"


def window(text=ASKS, *titles):
    titles = titles or ("", "Allow", "Don\u2019t Allow")
    return {"texts": ["", text], "buttons": [[title, f"<{title}>"] for title in titles]}


class Prompt(Fixture):
    """One button of one prompt on one kind of machine; otherwise nothing."""

    def test_only_the_button_that_refuses_the_simulators_microphone_is_chosen(self):
        self.assertEqual(prompt.choose([window()])[0], "<Don\u2019t Allow>")
        plain = window(ASKS.replace("\u201c", '"').replace("\u201d", '"'), "Don't Allow", "Allow")
        self.assertEqual(prompt.choose([window("Update tonight?"), plain])[0], "<Don't Allow>")
        for windows in (
            [],
            [window(ASKS.replace("Microphone", "Camera"))],
            [window(ASKS.replace("SimulatorTrampoline", "Terminal"))],
            [window("Before. " + ASKS)],
            [window(ASKS, "Allow")],
            [window(ASKS, "Allow", "OK")],
            [window(ASKS, "Don't Allow", "Don\u2019t Allow")],
            [window(), window()],
        ):
            button, why = prompt.choose(windows)
            self.assertIsNone(button)
            self.assertTrue(why)

    def test_only_the_sandboxs_runner_on_a_virtual_machine_is_the_sandbox(self):
        runner = os.path.join(prompt.CHECKOUT, ".grok-mac", "run.py")
        good = f"python3 -B {runner} --task liveview-probe --run-id run-0123456789abcdef"

        def where(parent, virtual="1\n"):
            def run(command, _):
                return parent if command[0].endswith("ps") else virtual
            with mock.patch.object(prompt, "run", run):
                return prompt.elsewhere()

        self.assertIsNone(where(good))
        for parent, virtual in (
            (None, "1"), ("-zsh", "1"), (good, "0"), (good, None),
            (good.replace(runner, "/tmp/.grok-mac/run.py"), "1"),
            (good.replace("liveview-", "cardea-"), "1"),
            (good.split(" --run-id")[0], "1"), (good.rsplit(" ", 1)[0], "1"),
        ):  # fmt: skip
            self.assertTrue(where(parent, virtual), (parent, virtual))
        self.assertTrue(prompt.elsewhere())  # and so not where these tests run

    def test_the_log_of_tccd_tells_an_open_question_of_the_simulator(self):
        self.assertEqual(prompt.is_open(PROMPTING), "217.97")
        self.assertIsNone(prompt.is_open(f"{PROMPTING}\n{RESULT}"))
        self.assertIsNone(prompt.is_open(PROMPTING.replace("Microphone", "Camera")))
        self.assertIsNone(prompt.is_open(PROMPTING.replace("SimulatorTrampoline", "Other")))
        self.assertEqual(prompt.answer_to(RESULT, "217.97"), 0)
        self.assertIsNone(prompt.answer_to(RESULT, "217.98"))

    def test_the_age_of_a_process_is_read(self):
        for age, minutes in (("00:21", 1), ("05:00", 6), ("02:05:00", 126), ("1-00:00:09", 1441)):
            self.assertEqual(prompt.minutes_of(age), minutes)

    def answer(self, windows, *logs, pressed=None):
        asked, self.photos = [], []

        def helper(what, _):
            asked.append(what)
            return {"windows": windows, "minutes": 3} if what == "look" else (
                pressed or {"pressed": prompt.REFUSE}
            )  # fmt: skip

        with mock.patch.object(prompt, "helper", helper), \
                mock.patch.object(prompt, "questions", side_effect=logs), \
                mock.patch.object(prompt, "picture", lambda path, _: self.photos.append(path)), \
                mock.patch.object(prompt.time, "sleep"):  # fmt: skip
            return prompt.answer(self.out, {}), asked

    def test_nothing_is_pressed_unless_window_and_log_agree(self):
        self.assertEqual(self.answer([window("Update?")]), (None, ["look"]))
        record, asked = self.answer([window()], RESULT)
        self.assertEqual((asked, record["refused"]), (["look"], False))

    def test_a_refusal_counts_once_tccd_confirms_it(self):
        both = f"{PROMPTING}\n{RESULT}"
        record, asked = self.answer([window()], PROMPTING, PROMPTING, both)
        self.assertEqual((asked, record["refused"]), (["look", "deny"], True))
        self.assertIn("a refusal", record["said"])
        self.assertEqual(len(self.photos), 2)
        record, _ = self.answer([window()], *[PROMPTING] * 5)
        self.assertFalse(record["refused"])
        self.assertIn("NO ANSWER", record["said"])
        record, _ = self.answer([window()], PROMPTING, pressed={"problem": "error -25204"})
        self.assertFalse(record["refused"])
        self.assertIn("-25204", record["said"])


class FirstPlayback(Fixture):
    """The gate's step around the prompt: what the playback checks do afterwards."""

    def play(self, moves=(), answers=(), away=None, trusted=True, page=True, host=None,
             up=None, audio=True):  # fmt: skip
        """`moves` is per start of the app, `answers` what prompt.answer finds.

        `up` tells per start whether the app comes up, if no call has started it yet;
        `audio` whether an app that hangs does so in the audio libraries.
        """
        self.ran, self.launched, self.steps = [], 0, []
        answers, moves = list(answers), list(moves)

        def launch():
            self.launched += 1
            self.steps.append("launch")
            if up is not None and not up[min(self.launched, len(up)) - 1]:
                raise device.NotUp("the bridge never answered; process 7 is gone")

        def audio_now():
            state["at"] += 5
            going = moves[min(self.launched, len(moves)) - 1]
            return {"playing": True, "position": state["at"] if going else 0} if page else None

        state = {"at": 0}

        def playback_sheet(*_):
            self.ran.append("sheet")
            return "fine"

        def open_device(gate_, kind):
            gate_.device, gate_.page = mock.Mock(kind=kind), mock.Mock()
            gate_.device.audio_now = audio_now
            gate_.device.answers.return_value = page
            gate_.device.pid = "7" if up is None else None
            gate_.device.stuck_in_audio.return_value = audio, "main thread in x"
            gate_.page.launch = launch
            gate_.try_sound()

        ticks = iter(range(0, 10**6, 5))
        body = {"functional_plan": staticmethod(lambda: [("iphone", playback_sheet, "new")]),
                "open_device": open_device, "use": lambda *_: None,
                "settle": lambda *_: self.steps.append("settle")}  # fmt: skip
        may = {"accessibility": trusted, "responsible": "/x/agent"}
        with mock.patch.object(checks, "SOUND", (playback_sheet,)), \
                mock.patch.object(prompt, "elsewhere", return_value=away), \
                mock.patch.object(prompt, "access", return_value=may), \
                mock.patch.object(prompt, "answer",
                                  side_effect=lambda *_: answers.pop(0) if answers else None) \
                as asked, \
                mock.patch.object(hang, "nobody_answers", return_value=host), \
                mock.patch.object(gate.Clock, "left", lambda _: 500), \
                mock.patch.object(gate, "time", mock.Mock(
                    wraps=time, monotonic=lambda: next(ticks), sleep=lambda _: None)):  # fmt: skip
            code, data = self.call("functional", body)
        return code, data, "\n".join(data["notes"]), asked.call_count

    REFUSED = {"said": "answered with refusal", "refused": True, "at": "10:00:00"}

    def test_elsewhere_or_without_access_nothing_is_played_or_answered(self):
        for options, words in (({"away": "this Mac is not a virtual machine"}, "not a virtual"),
                               ({"trusted": False}, "Accessibility for /x/agent")):  # fmt: skip
            shutil.rmtree(self.cache, ignore_errors=True)
            _, _, notes, asked = self.play(**options)
            self.assertEqual((asked, self.launched, self.ran), (0, 0, ["sheet"]))
            self.assertIn(words, notes)

    def test_without_a_prompt_the_checks_go_on(self):
        code, data, notes, _ = self.play([True])
        self.assertEqual((code, data["tests_passed"], self.ran), (0, 1, ["sheet"]))
        self.assertIn("no microphone prompt came", notes)

    def test_after_the_answer_playback_is_checked(self):
        code, data, notes, _ = self.play([True], [None, self.REFUSED])
        self.assertEqual((code, data["tests_passed"], self.ran), (0, 1, ["sheet"]))
        self.assertIn("answered with refusal", notes)
        with open(os.path.join(self.out, "microphone-permission.log"), encoding="utf-8") as log:
            self.assertIn("answered with refusal", log.read())

    def test_a_second_start_after_the_answer_is_named(self):
        _, data, notes, _ = self.play([False, True], [None, self.REFUSED])
        self.assertEqual(data["tests_passed"], 1)
        self.assertIn("still blocked after the answer", notes)

    def test_an_app_that_still_hangs_keeps_the_checks_skipped(self):
        _, data, notes, _ = self.play([False], [None, self.REFUSED], page=False)
        self.assertEqual((data["tests_passed"], data["tests_skipped"], self.ran), (0, 1, []))
        self.assertIn("although the microphone was refused", notes)
        # The next call finds no prompt any more, and skips for the same reason.
        _, data, notes, _ = self.play([False], page=False)
        self.assertEqual((data["tests_passed"], data["tests_skipped"], self.ran), (0, 1, []))
        code, data, *_ = self.play([True])
        self.assertEqual((code, data["tests_passed"], self.ran), (0, 1, ["sheet"]))

    def test_an_app_that_no_call_has_started_is_started_first(self):
        # Installed by an earlier call: nothing answers until somebody starts it.
        code, data, notes, _ = self.play([True], up=[True])
        self.assertEqual(self.steps[:2], ["launch", "settle"])
        self.assertEqual((code, data["tests_passed"], self.ran), (0, 1, ["sheet"]))
        self.assertNotIn("DID NOT COME UP", notes)

    def test_an_app_that_did_not_come_up_is_started_once_more_and_named(self):
        code, data, notes, _ = self.play([True], up=[False, True])
        self.assertEqual((code, data["tests_passed"], self.ran), (0, 1, ["sheet"]))
        self.assertIn("THE APP DID NOT COME UP and was started once more", notes)
        self.assertIn("process 7 is gone", notes)
        self.assertIn("playback moves", notes)

    def test_an_app_that_never_comes_up_is_not_blamed_on_the_microphone(self):
        self.play([False], [None, self.REFUSED], page=False)  # leaves the refusal behind
        self.assertTrue(os.path.exists(os.path.join(self.cache, "state", "microphone-refused")))
        _, data, notes, _ = self.play(up=[False], page=False)
        self.assertEqual(self.launched, 3)  # twice, and once more for the checks
        self.assertEqual((data["tests_skipped"], self.ran), (0, ["sheet"]))
        self.assertNotIn("although the microphone was refused", notes)
        self.assertIn("could not be tried: the bridge never answered", notes)
        self.assertIn("never asked to play", notes)

    def test_a_hang_outside_the_audio_libraries_is_not_blamed_on_it_either(self):
        _, data, notes, _ = self.play([False], [None, self.REFUSED], page=False, audio=False)
        self.assertEqual((data["tests_skipped"], self.ran), (0, ["sheet"]))
        self.assertNotIn("although the microphone was refused", notes)
        self.assertIn("does not answer since it was asked to play (main thread in x)", notes)

    def test_a_question_that_stays_open_keeps_the_checks_skipped(self):
        _, data, *_ = self.play([False], page=False, host=hang.NO_ANSWER)
        self.assertEqual((data["tests_passed"], data["tests_skipped"], self.ran), (0, 1, []))

    def test_playback_that_stands_still_is_left_to_the_checks(self):
        _, _, notes, _ = self.play([False], [None, self.REFUSED])
        self.assertEqual(self.ran, ["sheet"])
        self.assertIn("the playback checks decide", notes)


class Stalled(Fixture):
    """A Mac that stands still decides nothing; everything else stays a failure."""

    REQUEST = (
        "2026-01-01 10:00:0{0}.000 Df LiveView[7:{1}] Launching process with config: "
        "com.apple.WebKit.WebContent\n"
        "2026-01-01 10:00:0{0}.100 Df LiveView[7:{1}] Launched process with PID: {2}\n"
    )
    WORD = "2026-01-01 10:00:{0} Df LiveView[7:1] (WebKit) WebContent[{1}] hello\n"

    def test_the_start_of_the_web_process_is_timed(self):
        log = self.REQUEST.format(1, "a1", 50) + self.WORD.format("01.500", 50)
        start = {"asked": 36001, "launched": 0.1, "spoke": 0.5}
        self.assertEqual(hang.web_start(log), start)
        # Another process speaks sooner; the last request decides.
        log += self.REQUEST.format(2, "b2", 60)
        self.assertIsNone(hang.web_start(log + self.WORD.format("03.000", 50))["spoke"])
        self.assertEqual(hang.web_start(log + self.WORD.format("36.000", 60))["spoke"], 34.0)
        self.assertIsNone(hang.web_start("nothing"))

    def test_a_long_log_keeps_its_start_and_its_end(self):
        kept = hang.both_ends("a" + "x" * 2 * hang.HEAD + "z")
        self.assertTrue(kept.startswith("ax") and kept.endswith("xz"))
        self.assertLess(len(kept), hang.HEAD + 50)

    def test_the_display_may_sleep_only_if_its_timer_runs(self):
        for timer, asleep, may in ((0, False, False), (10, False, True), (0, True, True)):
            found = {"power": f" sleep 1\n displaysleep   {timer}\n", "display": {"asleep": asleep}}
            self.assertEqual(mac.may_sleep(found), may)

    def verdict(self, late=0.0, slow=0.0, asleep=False, pulse=None, start=None, since=5):
        watch, now = mac.Watch(), time.monotonic()
        watch.late, watch.slow = [(now, late), (now - 90, 99)], [(now, slow), (now - 90, 99)]
        if start:
            start = dict(zip(("asked", "launched", "spoke"), start))
        found = {"display": {"asleep": asleep}, "load": [500, 500, 500]}
        return mac.verdict(watch, now - since, found, pulse, start)

    def test_only_proof_blames_the_mac(self):
        clock = time.localtime()
        today = clock.tm_hour * 3600 + clock.tm_min * 60 + clock.tm_sec
        # Load, a slow second and an older stall prove nothing.
        self.assertIsNone(self.verdict(late=1.0, slow=2.0))
        self.assertIn("stood still for 4 s", self.verdict(late=4.0))
        self.assertIn("does nothing", self.verdict(slow=6.0))
        self.assertIsNone(self.verdict(start=(today - 2, 0.9, 1.0)))
        self.assertIn("needed 34 s", self.verdict(start=(today - 40, 34.0, 35.0), since=60))
        self.assertIsNone(self.verdict(start=(today - 300, 34.0, 35.0), since=60))
        # A late first word may be the app's own main thread.
        self.assertIsNone(self.verdict(start=(today - 40, 0.3, 34.0), since=60))
        # A page without frames is only excused if the display sleeps.
        self.assertIsNone(self.verdict(pulse={"frames": 0, "timers": 0}))
        self.assertIn("no frames", self.verdict(pulse={"frames": 0}, asleep=True))
        self.assertIsNone(self.verdict(pulse={"frames": 60}, asleep=True))

    def test_the_watch_sees_a_program_that_starts_slowly(self):
        watch = mac.Watch(spawn=(sys.executable, "-c", "import time; time.sleep(.4)"))
        since = time.monotonic()
        watch.start()
        self.addCleanup(watch.stop)
        while not watch.slow and time.monotonic() - since < 20:
            time.sleep(0.05)
        self.assertGreaterEqual(watch.worst(since)[1], 0.4)
        self.assertEqual(watch.worst(time.monotonic()), (0, 0))

    def body(self, broken=()):
        self.ran = []

        def shelf(*_):
            self.ran.append("shelf")
            if "shelf" in broken:
                raise AssertionError("gone")

        def offline(*_):
            self.ran.append("offline")
            if "offline" in broken:
                raise AssertionError("empty")

        plan = [("iphone", shelf, "new"), ("iphone", offline, "new")]
        return {"functional_plan": staticmethod(lambda: plan), "open_device": lambda *_: None,
                "use": lambda *_: None, "settle": lambda *_: None}  # fmt: skip

    def test_an_undecided_check_never_passes_and_is_repeated(self):
        with mock.patch.object(mac, "verdict", return_value="the Mac stood still"):
            code, data = self.call("functional", self.body(["shelf"]))
        self.assertEqual((code, data["ok"], data["complete"]), (2, False, False))
        self.assertEqual((data["tests_passed"], data["tests_failed"]), (1, 0))
        self.assertTrue(data["notes"][0].startswith("UNDECIDED iphone/new/shelf: the Mac"))
        self.assertIn("seen: gone", data["notes"][0])
        code, data = self.call("functional", self.body())
        self.assertEqual((code, self.ran), (0, ["shelf"]))
        self.assertTrue(any(n.startswith("earlier attempt undecided") for n in data["notes"]))

    def test_an_unexplained_failure_stays_one_with_the_state_of_the_mac(self):
        code, _ = self.call("functional", self.body(["shelf"]))
        self.assertEqual(code, 1)
        with open(os.path.join(self.out, "mac.json"), encoding="utf-8") as source:
            seen = json.load(source)["seen"]
        self.assertEqual([s["when"] for s in seen], ["start", "iphone/new/shelf"])
        self.assertIn("load", seen[1])

    def test_a_decided_failure_counts_beside_an_undecided_one(self):
        with mock.patch.object(mac, "verdict", side_effect=["stood still", None]):
            code, data = self.call("functional", self.body(["shelf", "offline"]))
        self.assertEqual((code, data["tests_failed"], data["complete"]), (1, 1, False))

    def test_a_broken_set_up_is_named_by_the_next_call(self):
        def boot(*_):
            raise RuntimeError("no boot")

        for reason, code, word in ((None, 1, "failed"), ("stood still", 2, "undecided")):
            with mock.patch.object(mac, "verdict", return_value=reason):
                got, data = self.call("functional", dict(self.body(), open_device=boot))
            self.assertEqual((got, data["ok"], data["complete"]), (code, False, False))
        code, data = self.call("functional", self.body())
        self.assertEqual(code, 0)
        for word in ("failed", "undecided"):
            self.assertTrue(any(
                n.startswith(f"earlier attempt {word}") and "no boot" in n for n in data["notes"]
            ))  # fmt: skip

    def test_a_display_that_sleeps_is_woken_for_the_call_only(self):
        body = dict(self.body(), look=lambda *_: {"power": "", "display": {"asleep": True}})
        with mock.patch.object(Children, "start") as start, mock.patch.object(gate.time, "sleep"):
            _, data = self.call("functional", body)
        command = start.call_args[0][0]
        self.assertEqual(command[0], "/usr/bin/caffeinate")
        self.assertIn("-t", command)
        self.assertTrue(any("caffeinate" in n for n in data["notes"]))


class Story(Fixture):
    """Every call tells the update story again and remembers how it ended before."""

    def tell(self, *problems, reason=None):
        def run(story):
            for number, problem in enumerate(problems):
                def part(problem=problem):
                    if problem:
                        raise problem
                story.record(NAMES[number], part)

        def open_device(gate_, _):
            gate_.device, gate_.page = mock.Mock(web_start=None), mock.Mock()
            gate_.device.pulse.return_value = None
            gate_.backend = gate_.old = gate_.new = mock.Mock()

        with mock.patch.object(checks.Update, "run", run), \
                mock.patch.object(gate.Gate, "old", None, create=True), \
                mock.patch.object(gate.Gate, "new", None, create=True), \
                mock.patch.object(mac, "verdict", return_value=reason):  # fmt: skip
            return self.call("update", {"open_device": open_device, "install": lambda _: None})

    def test_it_passes_twice_and_an_earlier_failure_stays_visible(self):
        good = [None] * len(NAMES)
        code, data = self.tell(AssertionError("sheet stays"), *good[1:])
        self.assertEqual((code, data["tests_failed"]), (1, 1))
        for times in (1, 2):
            code, data = self.tell(*good)
            self.assertEqual((code, data["tests_passed"]), (0, len(NAMES)))
            notes = "\n".join(data["notes"])
            self.assertIn(f"passed completely {times} of {times + 1} times", notes)
            self.assertIn("failed at prepare the old app: sheet stays", notes)

    def test_a_stalled_mac_leaves_the_story_undecided(self):
        good = [None] * len(NAMES)
        code, data = self.tell(None, AssertionError("late"), *good[2:], reason="stood still")
        self.assertEqual((code, data["ok"], data["complete"]), (2, False, False))
        self.assertIn("passed completely 0 of 1 times", "\n".join(data["notes"]))
        code, data = self.tell(*good)
        self.assertEqual(code, 0)
        self.assertIn("undecided at interrupted download", "\n".join(data["notes"]))


    def test_nothing_of_an_earlier_run_is_left_when_the_app_starts_fresh(self):
        order = []

        def install(gate_):
            order.extend(call[0] for call in gate_.backend.method_calls)
            order.append("install")

        with mock.patch.object(gate.Gate, "install", install):
            body = {"open_device": lambda g, _: (setattr(g, "device", mock.Mock(web_start=None)),
                                                 setattr(g, "page", mock.Mock()),
                                                 setattr(g, "backend", mock.Mock()))}  # fmt: skip
            with mock.patch.object(checks.Update, "run", lambda _: None), \
                    mock.patch.object(gate.Gate, "old", None, create=True), \
                    mock.patch.object(gate.Gate, "new", None, create=True):  # fmt: skip
                self.call("update", body)
        self.assertEqual(order, ["forget_reader", "install"])


class Switches(unittest.TestCase):
    """An update counts only if the version before it really ran until then."""

    def update(self):
        old, new = (types.SimpleNamespace(version=f"index-{n}.js") for n in ("old", "new"))
        reader, backend = mock.Mock(), mock.Mock()
        reader.device.audio.return_value = {"playing": True, "position": 1.0}
        return checks.Update(reader, backend, old, new, None, silent="no sound")

    def test_after_the_cut_the_server_offers_the_old_bundle_again(self):
        update = self.update()
        origin, offered = update.backend.origin, []
        origin.listener = None
        origin.start.side_effect = lambda: offered.append(origin.bundle)
        for running, passes in ((update.old.version, True), (update.new.version, False)):
            with mock.patch.object(checks, "running_version", return_value=running), \
                    mock.patch.object(checks.time, "sleep"), \
                    mock.patch.object(update, "compare"):  # fmt: skip
                with contextlib.nullcontext() if passes else self.assertRaises(AssertionError):
                    update.before = None
                    update.interrupted()
        self.assertEqual(offered, [update.old, update.old])

    def switch(self, update, *versions):
        update.backend.origin.bundle = update.old
        update.backend.origin.requests = []
        state = {"share": 0.47}
        with mock.patch.object(checks, "running_version", side_effect=versions), \
                mock.patch.object(checks, "scroll_reader"), \
                mock.patch.object(checks.time, "sleep"), \
                mock.patch.object(update, "stable", return_value=state), \
                mock.patch.object(update, "compare", return_value=state), \
                mock.patch.object(update, "wait_version", return_value=0.31):  # fmt: skip
            return update.switch(update.old, update.new, "update")

    def test_an_update_that_had_come_before_fails(self):
        update = self.update()
        with self.assertRaisesRegex(AssertionError, "index-new.js ran before the switch, not index-old"):
            self.switch(update, "index-new.js")
        self.assertIs(update.backend.origin.bundle, update.old)
        self.assertEqual(update.page.save.call_args[0][1][0]["before"], "index-new.js")

    def test_a_switch_names_both_versions_and_the_time(self):
        update = self.update()
        said = self.switch(update, "index-old.js", "index-new.js")
        self.assertIn("index-old.js -> index-new.js in 0.31 s", said)
        self.assertIs(update.backend.origin.bundle, update.new)
        seen = update.page.save.call_args[0][1][0]
        self.assertEqual((seen["after"], seen["seconds"]), ("index-new.js", 0.31))


class WrongChapter(unittest.TestCase):
    def test_only_the_page_left_and_the_one_asked_for_may_show(self):
        good = [[0, "Spoken"], [300, None], [340, "Long"]]
        self.assertEqual(checks.wrong_chapters(good, "Spoken", "Long"), [])
        bad = [[0, "Spoken"], [20, "Other"], [270, "Long"]]
        self.assertEqual(checks.wrong_chapters(bad, "Spoken", "Long"), [("Other", 250)])


class Narration(unittest.TestCase):
    """A narration file may be looked up, but not lost, cut or altered."""

    BLOB = b"caff and the sound"

    def files(self, content=BLOB, used=1, name="aa11.caf"):
        digest = hashlib.sha256(content).hexdigest()
        return {name: {"size": len(content), "sha256": digest, "used": used}}

    def test_only_the_time_may_change(self):
        before = self.files()["aa11.caf"]

        def said(files):
            return checks.changed_audio(before, files.get("aa11.caf"))

        self.assertIsNone(said(self.files(used=999)))
        self.assertIn("is missing", said({}))
        self.assertIn("changed its size: 18 -> 4 bytes", said(self.files(b"caff")))
        self.assertIn("changed its content", said(self.files(b"caff and the SOUND")))

    def test_a_loss_fails_the_comparison_of_two_snapshots(self):
        one = {"keep": {}, "stores": {}, "background": "b", "share": 0.5, "audio": self.files()}
        checks.intact(one, dict(one, audio=self.files(used=7)), "update")
        with self.assertRaisesRegex(AssertionError, "update: narration aa11.caf is missing"):
            checks.intact(one, dict(one, audio={}), "update")

    def settled(self, *steps):
        """`steps` are what the directory holds, one after the other; the last one stays."""
        clock, left = [0.0], list(steps)

        def sleep(seconds):
            clock[0] += seconds
            if len(left) > 1:
                left.pop(0)

        def get(path):
            if path.endswith("/aa11"):
                return self.BLOB
            raise urllib.error.HTTPError(path, 404, "", None, None)

        page = mock.Mock()
        page.device.audio_files.side_effect = lambda: left[0]
        with mock.patch.object(checks.time, "monotonic", lambda: clock[0]), \
                mock.patch.object(checks.time, "sleep", sleep):  # fmt: skip
            return checks.settled_audio(page, mock.Mock(get=get)), clock[0]

    def test_it_waits_for_running_downloads(self):
        part = self.files(b"caf", name="aa11.caf.part")
        two = {**self.files(), **self.files(b"other", name="bb22.caf")}
        files, waited = self.settled({}, part, part, self.files(), two)
        self.assertEqual(sorted(files), ["aa11.caf", "bb22.caf"])
        self.assertGreaterEqual(waited, 2 + checks.AUDIO_QUIET)

    def test_a_file_that_is_not_the_servers_never_settles(self):
        with self.assertRaisesRegex(AssertionError, "aa11 is not as long.*4 of 18 bytes"):
            self.settled(self.files(b"caff"))
        with self.assertRaisesRegex(AssertionError, "aa11 differs from.*other content"):
            self.settled(self.files(b"caff and the SOUND"))

    def test_the_notes_of_the_shell_are_no_narration(self):
        with tempfile.TemporaryDirectory() as root:
            folder = os.path.join(root, "Library", "Caches", "lv-audio")
            os.makedirs(folder)
            for name in ("_purge_caf_v2", "index.json", "aa11.caf", "bb22.caf.part"):
                with open(os.path.join(folder, name), "wb") as out:
                    out.write(self.BLOB)
            phone = device.Device("iphone", root, Children(), root)
            with mock.patch.object(phone, "data", return_value=root):
                found = phone.audio_files()
        self.assertEqual(sorted(found), ["aa11.caf", "bb22.caf.part"])
        self.assertEqual(found["aa11.caf"]["sha256"], hashlib.sha256(self.BLOB).hexdigest())


class Busy(Fixture):
    """What else runs on the Mac, and waiting for it, never decides a check."""

    def test_only_simulators_of_the_gate_are_shut_down(self):
        listed = {"devices": {"iOS": [
            {"udid": "A", "name": "lv-gate-iphone", "state": "Booted"},
            {"udid": "B", "name": "iPhone 18 Pro", "state": "Booted"},
            {"udid": "C", "name": "lv-gate-other-tool", "state": "Booted"},
            {"udid": "D", "name": "lv-gate-ipad", "state": "Shutdown"},
        ]}}  # fmt: skip
        body = {"functional": lambda self_: self_.report.data.update(ok=True)}
        with mock.patch.object(device, "simctl", return_value=json.dumps(listed)) as simctl:
            code, data = self.call("functional", body)
        shut = [c[0][1] for c in simctl.call_args_list if c[0][0] == "shutdown"]
        self.assertEqual((code, shut), (0, ["A"]))
        self.assertTrue(any("left alone: iPhone 18 Pro B" in n for n in data["notes"]))

    def test_rest_needs_three_idle_samples_whatever_the_load_says(self):
        self.assertFalse(mac.at_rest([(1, 90.0), (1, 90.0)]))
        self.assertTrue(mac.at_rest([(300, 5.0), (300, 80.0), (290, 75.0), (280, 90.0)]))
        self.assertFalse(mac.at_rest([(300, 80.0), (290, 20.0), (280, 90.0)]))
        self.assertTrue(mac.at_rest([(0, None)] * 3))
        self.assertFalse(mac.at_rest([(10_000, None)] * 3))

    def rest(self, idle, reserve=0):
        """Boot on a Mac that is this idle; returns (notes, seconds waited)."""
        clock = [0.0]

        def activity(*_):
            clock[0] += 2
            return 300.0, idle

        def functional(self_):
            self_.reserve = reserve
            with mock.patch.object(gate.time, "monotonic", lambda: clock[0]), \
                    mock.patch.object(gate.time, "sleep"), \
                    mock.patch.object(self_.clock, "left", lambda: 400 - clock[0]), \
                    mock.patch.object(mac, "activity", activity):  # fmt: skip
                self_.rest("iphone")

        _, data = self.call("functional", {"functional": functional})
        return "\n".join(data["notes"]), clock[0]

    def test_the_wait_ends_with_rest_the_limit_or_the_budget(self):
        notes, waited = self.rest(85.0)
        self.assertIn("iphone: settled after 6 s: load 300.0, 85 % idle", notes)
        notes, waited = self.rest(3.0)
        self.assertIn("STILL BUSY, going on", notes)
        self.assertLessEqual(waited, gate.SETTLE + 2)
        self.assertLessEqual(self.rest(3.0, reserve=360)[1], 42)

    def test_a_busy_mac_does_not_excuse_a_failure(self):
        def shelf(*_):
            raise AssertionError("gone")

        plan = [("iphone", shelf, "new")]
        body = {"functional_plan": staticmethod(lambda: plan), "open_device": lambda *_: None,
                "use": lambda *_: None, "settle": lambda *_: None}  # fmt: skip
        with mock.patch.object(os, "getloadavg", return_value=(371.0, 200.0, 100.0)):
            code, data = self.call("functional", body)
        self.assertEqual((code, data["tests_failed"]), (1, 1))
        with open(os.path.join(self.out, "functional.json"), encoding="utf-8") as source:
            self.assertEqual(json.load(source)["results"]["iphone/new/shelf"]["load"], 371.0)


class Sheet(unittest.TestCase):
    def test_a_sheet_that_stays_says_what_the_page_heard(self):
        with tempfile.TemporaryDirectory() as root:
            phone = mock.Mock(log_dir=root, kind="iphone")
            phone.gesture.return_value = [[1, 2]]
            phone.pulse.return_value = {"frames": 0, "timers": 20}
            heard = {"heard": [[1, "pointerdown", 1, 1], [2, "pointercancel", 1, 9]]}
            box = {"x": 0, "y": 60, "w": 400, "h": 814, "label": "Settings"}
            one = page.Page(phone)
            one.height = 874
            with mock.patch.object(one, "js", side_effect=lambda b: heard if "?? null" in b else None), \
                    mock.patch.object(one, "dialog", return_value=box), \
                    mock.patch.object(one, "box", return_value=None), \
                    mock.patch.object(page.time, "sleep"):  # fmt: skip
                with self.assertRaisesRegex(page.Missing, "Settings sheet stays; 6 attempts.*"
                                            "1 pointers go down, 0 up and 1 cancelled"):  # fmt: skip
                    one.dismiss()
            self.assertTrue(os.path.exists(os.path.join(root, "iphone-sheet-stays.json")))


class Opening(unittest.TestCase):
    """`open` returns for the new chapter only, never for the one being left."""

    OLD, NEW = "The old chapter. " * 40, "The new chapter. " * 40

    def open(self, shown, here="#book/01.md", anew=False):
        """Open book/02.md in a real script engine.

        The reader shows each text of `shown` for one look, the last for good.
        Returns how many looks it took to be shown, or None when `open` gave up on
        that. `anew` loads the page again once the chapter is there.
        """
        clock, scripts = [0.0], []

        def js(body):
            scripts.append(body)
            return self.run_page(scripts, shown, here, anew) if len(scripts) > 1 else None

        def sleep(seconds):
            clock[0] += seconds

        one = page.Page(mock.Mock(js=js))
        # Few looks: each one starts the engine again. Only `page` gets this clock:
        # `subprocess` sleeps, too, while it waits for the engine to end.
        clockwork = types.SimpleNamespace(
            monotonic=lambda: clock[0], sleep=lambda seconds: sleep(seconds * 40)
        )
        with mock.patch.object(page, "time", clockwork):
            try:
                one.open("book/02.md")
            except page.Missing as problem:
                if "was shown, but" in str(problem):
                    raise
                return None
        return len(scripts) - 2  # without the first, and the one that sees it stay

    @staticmethod
    def run_page(scripts, shown, here, anew):
        """The answer of the last script, after all earlier ones on the same page."""
        program = """
        const [scripts, shown, here, anew] = JSON.parse(process.argv.at(-1));
        globalThis.location = { hash: here };
        let look = 0;
        globalThis.document = { querySelector: () => {
          const text = shown[Math.min(look, shown.length - 1)];
          return text === null ? null
            : { textContent: text, getBoundingClientRect: () => ({ width: 400 }) };
        } };
        let answer, now = 0;
        globalThis.performance = { now: () => now };
        globalThis.setTimeout = (next, ms) => { now += ms; look++; next(); };
        for (const script of scripts) {
          if (anew && script.includes('__gateOpen ===')) delete globalThis.__gateOpen;
          answer = await new Function(script)();
          look++;
        }
        console.log(JSON.stringify(answer ?? null));
        """
        done = subprocess.run(
            [ENGINE, "-e", program, json.dumps([scripts, shown, here, anew])],
            capture_output=True, text=True, timeout=30, check=True,
        )  # fmt: skip
        return json.loads(done.stdout)

    def setUp(self):
        if not ENGINE:
            self.skipTest("needs bun or node, which the development shell has")

    def test_the_chapter_being_left_does_not_count(self):
        self.assertEqual(self.open([self.OLD, self.OLD, self.OLD, self.NEW]), 3)
        self.assertIsNone(self.open([self.OLD]))

    def test_neither_an_empty_reader_nor_a_missing_one_counts(self):
        self.assertEqual(self.open([self.OLD, None, "Loading", self.NEW]), 3)

    def test_from_the_shelf_the_first_text_counts(self):
        self.assertEqual(self.open([None, None, self.NEW], here=""), 2)

    def test_a_chapter_that_is_open_already_counts(self):
        for here in ("#book/02.md", "#book%2F02.md&lang=en"):
            self.assertEqual(self.open([self.NEW], here=here), 1)

    def test_a_chapter_that_goes_away_again_fails_and_says_for_how_long(self):
        with self.assertRaisesRegex(page.Missing, r"02.md was shown, but it went away after "
                                    r"32 ms, for 48 ms"):  # fmt: skip
            self.open([self.OLD, self.NEW, self.NEW, self.NEW, None, None, None, self.NEW])
        with self.assertRaisesRegex(page.Missing, "went away after 0 ms, for good"):
            self.open([self.OLD, self.NEW, None])

    def test_a_page_that_was_loaded_anew_is_no_opened_chapter(self):
        with self.assertRaisesRegex(page.Missing, "was shown, but the page was loaded anew"):
            self.open([self.OLD, self.NEW], anew=True)


class State(Fixture):
    def test_results_belong_to_their_inputs(self):
        os.makedirs(self.cache)
        path = os.path.join(self.cache, "perf.json")
        gate.State(path, "one").put("a", 1)
        self.assertEqual(gate.State(path, "one").results, {"a": 1})
        self.assertEqual(gate.State(path, "two").results, {})


STAND_IN = """#!%s -BSE
import http.server, json, os, sys
with open(os.environ["LIVEVIEW_STORE_DIR"] + ".calls", "a") as out:
    out.write(json.dumps(sys.argv[1:]) + "\\n")
if sys.argv[1] == "sync":
    sys.exit()
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(str(os.getpid()).encode())
    def log_message(self, *_):
        pass
http.server.HTTPServer(("127.0.0.1", int(sys.argv[-1])), Handler).serve_forever()
"""


class Server(Fixture):
    """The server's side of the gate, with a stand-in for the server."""

    def backend(self):
        os.makedirs(self.out)
        ports = []
        for _ in range(2):
            with socket.socket() as free:
                free.bind(("127.0.0.1", 0))
                ports.append(free.getsockname()[1])
        for name, port in zip(("ORIGIN_PORT", "SERVER_PORT"), ports):
            patch = mock.patch.object(backends, name, port)
            patch.start()
            self.addCleanup(patch.stop)
        program = os.path.join(self.out, "liveview")
        with open(program, "w", encoding="utf-8") as out:
            out.write(STAND_IN % sys.executable)
        os.chmod(program, 0o755)
        children = Children()
        self.addCleanup(children.stop_all)
        return backends.Backend(self.cache, program, self.out, children)

    def test_both_bundles_run_against_one_server(self):
        backend = self.backend()
        backend.start()
        self.addCleanup(backend.stop)
        gate_ = gate.Gate.__new__(gate.Gate)
        gate_.backend, gate_.device, gate_.recorder = backend, mock.Mock(), ""
        for side in ("old", "new"):
            directory = os.path.join(self.out, side)
            os.makedirs(directory)
            with open(os.path.join(directory, "index.html"), "w", encoding="utf-8") as page_:
                page_.write(f'<script src="index-{side}.js">')
            setattr(gate_, side, gate.netlib.Bundle(directory))

        def ask(path):
            url = f"http://127.0.0.1:{backends.ORIGIN_PORT}{path}"
            with urllib.request.urlopen(url, timeout=10) as answer:
                return answer.read().decode()

        seen = []
        for side in ("old", "new", "old"):
            gate_.swap(side)
            seen.append((json.loads(ask("/app-dist/manifest.json"))["version"], ask("/api")))
        process = str(backend.server.pid)
        self.assertEqual(
            seen, [(f"index-{side}.js", process) for side in ("old", "new", "old")]
        )
        with open(backend.store + ".calls", encoding="utf-8") as calls:
            self.assertEqual(len(calls.readlines()), 1)
        self.assertEqual(backend.children.running, [backend.server])

    def test_the_server_and_a_publish_use_the_same_store(self):
        backend = self.backend()
        with mock.patch.dict(os.environ, {"LIVEVIEW_STORE_DIR": "/elsewhere"}):
            backend.start()
            self.addCleanup(backend.stop)
            backend.sync("--no-audio")
        with open(backend.store + ".calls", encoding="utf-8") as calls:
            first, second = map(json.loads, calls)
        self.assertEqual(first[-2:], ["--port", str(backends.SERVER_PORT)])
        self.assertEqual((second[0], second[-1]), ("sync", "--no-audio"))
        self.assertTrue(backend.store.startswith(self.cache))

    def test_the_statements_fit_the_schema_of_the_store(self):
        backend = self.backend()
        os.makedirs(backend.store)
        with contextlib.closing(sqlite3.connect(backend.database)) as database:
            path = os.path.join(build.CHECKOUT, "src", "store", "sql", "schema.sql")
            with open(path, encoding="utf-8") as source:
                database.executescript(source.read())
            database.execute("insert into books (slug, label, default_rendition) values ('b', 'B', 'text')")
            database.execute("insert into settings (key, value, updated_at) values ('k', '1', 5)")
            database.execute("insert into progress (path, scroll, updated_at) values ('b', 1, 5)")
            database.commit()
        self.assertEqual(backend.narrated(), (0, 0))
        backend.same_order()
        self.assertEqual(backend.query("select created_at, updated_at from books"), [(1, 1)])
        backend.forget_reader()
        for table in ("settings", "progress"):
            self.assertEqual(backend.query(f"select count(*) from {table}"), [(0,)])
        with contextlib.closing(sqlite3.connect(backend.database)) as database:
            database.execute("pragma foreign_keys = off")
            database.execute("insert into books (slug, label, default_rendition, audio_on) values ('off', 'B', 'text', 0)")
            chapters = (("b", "s", "a"), ("b", "s", "a"), ("b", "s", None), ("b", None, None), ("off", "s", None))
            for number, (book, script, audio) in enumerate(chapters):
                database.execute(
                    "insert into chapters (book_slug, rendition, lang, rel_path, file_type, content_hash,"
                    " speech_hash, audio_hash) values (?, 'text', 'en', ?, 'markdown', '', ?, ?)",
                    (book, str(number), script, audio),
                )
            database.commit()
        self.assertEqual(backend.narrated(), (2, 3))


class Build(Fixture):
    def builder(self, left=100):
        os.makedirs(self.out)
        clock = types.SimpleNamespace(left=lambda: left)
        return build.Builder(self.cache, self.out, Children(), clock)

    def test_a_step_is_done_only_for_the_same_inputs(self):
        builder = self.builder()
        builder.finish("server", "one")
        self.assertTrue(builder.done("server", "one"))
        self.assertFalse(builder.done("server", "two"))

    def test_a_download_with_another_checksum_is_refused(self):
        builder = self.builder()

        def write(command, log, env=None, cwd=None):
            with open(command[command.index("-o") + 1], "wb") as out:
                out.write(b"something else")

        builder.run = write
        with self.assertRaisesRegex(RuntimeError, "checksum"):
            builder.fetch("bun")
        self.assertEqual(os.listdir(os.path.join(self.cache, "downloads")), [])
        self.assertFalse(os.path.exists(os.path.join(builder.steps, "tool-bun")))

    def test_a_changed_statement_of_the_store_builds_the_server_again(self):
        sources = list(build.walk(build.CHECKOUT, build.SERVER_PATHS))
        for name in ("schema.sql", "to-version-2.sql", "queries.sql"):
            self.assertIn(os.path.join("src", "store", "sql", name), sources)

    def test_a_build_stops_when_the_time_is_over(self):
        begun = time.monotonic()
        with self.assertRaises(OutOfBudget):
            self.builder().children.run(
                ["sleep", "60"], os.path.join(self.out, "b.log"), 0.3
            )
        self.assertLess(time.monotonic() - begun, 10)
        with self.assertRaises(OutOfBudget):
            build.Builder(
                self.cache, self.out, Children(), types.SimpleNamespace(left=lambda: 3)
            ).run(["true"], "b")

    def test_mirror_leaves_unchanged_files_alone(self):
        source, target = self.out, self.cache
        os.makedirs(os.path.join(source, "web"))
        for name in ("a", "b"):
            with open(os.path.join(source, "web", name), "w", encoding="utf-8") as out:
                out.write(name)
        build.mirror(source, target, ["web"])
        os.utime(os.path.join(target, "web", "a"), (1, 1))
        os.unlink(os.path.join(source, "web", "b"))
        build.mirror(source, target, ["web"])
        self.assertEqual(os.stat(os.path.join(target, "web", "a")).st_mtime, 1)
        self.assertEqual(os.listdir(os.path.join(target, "web")), ["a"])

    def test_the_checked_in_project_still_calls_tauri_once(self):
        project = os.path.join(build.CHECKOUT, "app", "src-tauri", "gen", "apple")
        with open(os.path.join(project, "project.yml"), encoding="utf-8") as source:
            self.assertEqual(source.read().count("- script: cargo tauri ios xcode-script"), 1)

    def test_the_pinned_rust_is_the_repository_toolchain(self):
        path = os.path.join(build.CHECKOUT, "rust-toolchain.toml")
        with open(path, encoding="utf-8") as source:
            self.assertIn(f'"{build.RUST}"', source.read())


if __name__ == "__main__":
    unittest.main()

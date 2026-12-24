"""Tests of the gate's own logic. They need neither macOS nor a network."""
import contextlib
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import build  # noqa: E402
import checks  # noqa: E402
import device  # noqa: E402
import gate  # noqa: E402
import hang  # noqa: E402
import perf  # noqa: E402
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
        self.assertEqual(data["tests_passed"], 2 * len(checks.ALL))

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


class Hang(Fixture):
    def test_the_main_thread_is_named(self):
        self.assertEqual(
            hang.main_thread(SAMPLE),
            ["start", "NativeAudioController.load(_:)", "-[AVAudioSession setActive:]",
             "mach_msg2_trap"],
        )  # fmt: skip
        self.assertEqual(hang.main_thread("nothing"), [])

    def test_a_silent_app_is_a_finding_and_not_a_harness_error(self):
        os.makedirs(self.out)
        phone = device.Device("iphone", self.cache, Children(), self.out)
        with mock.patch.object(device, "ask", side_effect=device.socket.timeout), \
                mock.patch.object(hang, "report", return_value=("main thread in x", None)):  # fmt: skip
            with self.assertRaisesRegex(device.Blocked, "/audio for 15 s; main thread in x"):
                phone.audio()

    def test_waits_end_with_the_budget(self):
        phone = device.Device("iphone", self.cache, Children(), self.out, lambda: 2.0)
        with mock.patch.object(device, "ask", side_effect=device.socket.timeout):
            for wait in (phone.audio, lambda: phone.touch("h"), phone.boot):
                with mock.patch.object(device, "simctl"), self.assertRaises(OutOfBudget):
                    wait()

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
            return ([dict(base, t=n, **f) for n, f in enumerate(frames)]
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
                _, host = hang.report(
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
            _, host = hang.report(
                os.path.join(self.out, "h"), "u", None, lambda path: True, lambda: 99
            )
        self.assertEqual(host, hang.NO_ANSWER)

    def test_playback_cases_without_sound_are_skipped_and_others_still_judged(self):
        results = runs(perf.skipped("why"), perf.skipped("why"), case="psheet")
        self.assertEqual(perf.compare(results)[1], [])
        self.assertTrue(perf.compare(runs(perf.broken("x"), run_of()))[1])


class State(Fixture):
    def test_results_belong_to_their_inputs(self):
        os.makedirs(self.cache)
        path = os.path.join(self.cache, "perf.json")
        gate.State(path, "one").put("a", 1)
        self.assertEqual(gate.State(path, "one").results, {"a": 1})
        self.assertEqual(gate.State(path, "two").results, {})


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

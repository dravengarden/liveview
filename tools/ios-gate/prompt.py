"""Answers one question of macOS, on one kind of machine: "Don't Allow".

On a Mac whose sound output also has input channels, the Simulator asks for the
microphone, and playback hangs until somebody answers. The owner of the sandbox VM
allowed the gate to refuse there. So everything below has to hold, or nothing is done:

- this is that VM (`elsewhere`), not another Mac;
- tccd has an open question about the microphone, asked by SimulatorTrampoline;
- a window of macOS's own prompt service says the same in its text;
- exactly one button in that window is titled "Don't Allow". No other is ever pressed.

It uses only the access that the process already has. It never asks for more, does
not touch the permission database, and presses the button as assistive software does.

As a program (`prompt.py access|look|deny`) it does the part that needs the system's
accessibility interface, which belongs in a short-lived process of its own.
"""
import ctypes
import json
import os
import re
import subprocess
import sys
import time

CHECKOUT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
SERVICE = "/System/Library/CoreServices/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter"
REFUSE = "Don't Allow"
QUESTION = re.compile(
    r"[\"\u201c]?SimulatorTrampoline(\.xpc)?[\"\u201d]? would like to access the Microphone\.?"
)
ASKED = re.compile(
    r"AUTHREQ_PROMPTING: msgID=([\d.]+), service=kTCCServiceMicrophone, "
    r"subject=Sub:\{com\.apple\.CoreSimulator\.SimulatorTrampoline\}"
)
ANSWERED = re.compile(r"AUTHREQ_RESULT: msgID=([\d.]+), authValue=(\d+)")


LONGEST = 12 * 60  # minutes to look back for a question that is still open


def run(command, seconds):
    """What a command printed, or None if it failed or took too long."""
    if seconds < 1:
        return None
    try:
        done = subprocess.run(
            command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=seconds,
        )  # fmt: skip
    except (OSError, subprocess.TimeoutExpired):
        return None
    return done.stdout.decode("utf-8", "replace") if done.returncode == 0 else None


# -- may it be done here ------------------------------------------------------


def elsewhere():
    """Why this is not the sandbox VM, or None if it is.

    The sandbox's coordinator puts its runner into the checkout and starts the gate
    from it. The second sign keeps out a real Mac on which someone does the same.
    """
    parent = run(["/bin/ps", "-ww", "-o", "command=", "-p", str(os.getppid())], 8) or ""
    words = parent.split()
    runner = os.path.join(CHECKOUT, ".grok-mac", "run.py")

    def value(flag):
        return words[words.index(flag) + 1] if flag in words[:-1] else ""

    if runner not in map(os.path.realpath, words):
        return "the gate was not started by the sandbox's runner"
    if not value("--task").startswith("liveview-") or not re.fullmatch(
        r"run-[a-z0-9]{8,32}", value("--run-id")
    ):
        return "the sandbox's runner names no LiveView run"
    if (run(["/usr/sbin/sysctl", "-n", "kern.hv_vmm_present"], 8) or "").strip() != "1":
        return "this Mac is not a virtual machine"
    return None


def helper(what, left):
    """Run the accessibility part. Returns what it said, or {"problem": ...}."""
    said = run([sys.executable, "-I", "-B", os.path.abspath(__file__), what], min(20, left()))
    try:
        return json.loads(said or "")
    except ValueError:
        return {"problem": f"no answer to {what!r}"}


def access(left=lambda: 3600.0):
    """What this process may do already. Asking causes no prompt."""
    return helper("access", left)


# -- what is asked ------------------------------------------------------------


def minutes_of(age):
    """Whole minutes, rounded up, of an age as `ps` writes it: [[days-]hours:]min:s."""
    days, _, rest = age.rpartition("-")
    parts = [int(part) for part in rest.split(":")]
    hours = parts[-3] if len(parts) > 2 else 0
    return (int(days or 0) * 24 + hours) * 60 + parts[-2] + 1


def questions(minutes, left=lambda: 3600.0):
    """tccd's record of what it asked a person and what was answered."""
    return run(
        ["/usr/bin/log", "show", "--last", f"{minutes}m", "--info", "--style", "compact",
         "--predicate", 'process == "tccd" AND (eventMessage CONTAINS "AUTHREQ_PROMPTING" '
         'OR eventMessage CONTAINS "AUTHREQ_RESULT")'], min(45, left()),
    ) or ""  # fmt: skip


def is_open(log):
    """The number of the Simulator's question about the microphone that is still open."""
    number = None
    for line in log.splitlines():
        asked, answered = ASKED.search(line), ANSWERED.search(line)
        if asked:
            number = asked.group(1)
        elif answered and answered.group(1) == number:
            number = None
    return number


def answer_to(log, number):
    """What tccd noted as the answer (0 is refused), or None."""
    found = [m.group(2) for m in ANSWERED.finditer(log) if m.group(1) == number]
    return int(found[-1]) if found else None


def titled(text):
    return " ".join(text.replace("\u2019", "'").split())


def choose(windows):
    """(the one button to press, None), or (None, why there is none).

    A window is {"texts": [...], "buttons": [[title, button], ...]}.
    """
    asking = [w for w in windows if any(QUESTION.fullmatch(titled(t)) for t in w["texts"])]
    if len(asking) != 1:
        return None, f"{len(asking)} windows show the Simulator's question about the microphone"
    found = [button for title, button in asking[0]["buttons"] if titled(title) == REFUSE]
    if len(found) != 1:
        return None, f"{len(found)} buttons are titled {REFUSE!r}"
    return found[0], None


# -- doing it -----------------------------------------------------------------


def picture(path, may):
    """Take a picture of the screen, if that needs no question of its own."""
    if may.get("screen_capture"):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        run(["/usr/sbin/screencapture", "-x", "-t", "jpg", path], 10)


def answer(out, may, left=lambda: 3600.0):
    """Refuse the Simulator's question if it is on the screen; return what happened.

    None means that there is no such window. Otherwise the record has `said`, one line
    for the notes, and `refused`, whether tccd confirms it.
    """
    seen = helper("look", left)
    if choose(seen.get("windows", []))[1]:
        return None  # no such window, or not one that may be answered
    record = {"at": time.strftime("%H:%M:%S"), "windows": seen["windows"], "refused": False}
    # The question is about as old as the process that shows it, which may be hours.
    log = questions(min(LONGEST, seen["minutes"] + 2), left)
    number = record["question"] = is_open(log)
    if not number:
        record["said"] = "a microphone prompt is on the screen, but tccd names no open question"
    else:
        shots = os.path.join(out, "screenshots")
        picture(os.path.join(shots, "mac-prompt-before.jpg"), may)
        pressed = record["pressed"] = helper("deny", left)
        if pressed.get("pressed") != REFUSE:
            record["said"] = f"the microphone prompt was not answered: {pressed.get('problem')}"
        else:
            for _ in range(4):
                time.sleep(1.5)
                log = questions(2, left)
                record["value"] = answer_to(log, number)
                if record["value"] is not None:
                    break
            record["refused"] = record["value"] == 0
            record["said"] = (
                f"the Simulator's microphone prompt was answered with {REFUSE!r} at "
                f"{record['at']}; tccd recorded "
                + {0: "a refusal", None: "NO ANSWER YET"}.get(
                    record["value"], f"the UNEXPECTED value {record['value']}"
                )
            )
        picture(os.path.join(shots, "mac-prompt-after.jpg"), may)
    record["tccd"] = [
        line[:600] for line in log.splitlines()
        if ASKED.search(line) or (number and f"msgID={number}," in line)
    ][-20:]  # fmt: skip
    return record


# -- the part with the accessibility interface --------------------------------


class Screen:
    """The windows of macOS's prompt service, and only those."""

    UTF8 = 0x08000100

    def __init__(self):
        self.minutes = 0  # how long the prompt service has been running
        frameworks = "/System/Library/Frameworks"
        self.ax = ctypes.CDLL(f"{frameworks}/ApplicationServices.framework/ApplicationServices")
        self.cf = ctypes.CDLL(f"{frameworks}/CoreFoundation.framework/CoreFoundation")
        self.cg = ctypes.CDLL(f"{frameworks}/CoreGraphics.framework/CoreGraphics")
        pointer, text = ctypes.c_void_p, ctypes.c_char_p
        for library, name, result, *arguments in (
            (self.ax, "AXIsProcessTrusted", ctypes.c_ubyte),
            (self.ax, "AXUIElementCreateApplication", pointer, ctypes.c_int),
            (self.ax, "AXUIElementSetMessagingTimeout", ctypes.c_int, pointer, ctypes.c_float),
            (self.ax, "AXUIElementCopyAttributeValue", ctypes.c_int, pointer, pointer,
             ctypes.POINTER(pointer)),
            (self.ax, "AXUIElementPerformAction", ctypes.c_int, pointer, pointer),
            (self.cg, "CGPreflightPostEventAccess", ctypes.c_bool),
            (self.cg, "CGPreflightScreenCaptureAccess", ctypes.c_bool),
            (self.cf, "CFStringCreateWithCString", pointer, pointer, text, ctypes.c_uint32),
            (self.cf, "CFStringGetCString", ctypes.c_ubyte, pointer, text, ctypes.c_long,
             ctypes.c_uint32),
            (self.cf, "CFGetTypeID", ctypes.c_ulong, pointer),
            (self.cf, "CFStringGetTypeID", ctypes.c_ulong),
            (self.cf, "CFArrayGetTypeID", ctypes.c_ulong),
            (self.cf, "CFArrayGetCount", ctypes.c_long, pointer),
            (self.cf, "CFArrayGetValueAtIndex", pointer, pointer, ctypes.c_long),
        ):  # fmt: skip
            function = getattr(library, name)
            function.restype, function.argtypes = result, arguments

    def access(self):
        """The three `is it allowed` questions that never open a prompt."""
        found = {
            "accessibility": bool(self.ax.AXIsProcessTrusted()),
            "post_events": bool(self.cg.CGPreflightPostEventAccess()),
            "screen_capture": bool(self.cg.CGPreflightScreenCaptureAccess()),
        }
        try:  # whom macOS holds responsible: that program is what has the access
            of = ctypes.CDLL(None).responsibility_get_pid_responsible_for_pid
            of.restype, of.argtypes = ctypes.c_int, [ctypes.c_int]
            command = run(["/bin/ps", "-o", "comm=", "-p", str(of(os.getpid()))], 5)
            found["responsible"] = (command or "").strip() or None
        except (AttributeError, OSError):
            found["responsible"] = None
        return found

    def name(self, text):
        return self.cf.CFStringCreateWithCString(None, text.encode(), self.UTF8)

    def get(self, element, attribute):
        """A text, a list of elements, or None."""
        value = ctypes.c_void_p()
        if self.ax.AXUIElementCopyAttributeValue(
            element, self.name(attribute), ctypes.byref(value)
        ) or not value.value:  # fmt: skip
            return None
        kind = self.cf.CFGetTypeID(value)
        if kind == self.cf.CFStringGetTypeID():
            text = ctypes.create_string_buffer(4096)
            good = self.cf.CFStringGetCString(value, text, len(text), self.UTF8)
            return text.value.decode("utf-8", "replace") if good else None
        if kind == self.cf.CFArrayGetTypeID():
            return [
                self.cf.CFArrayGetValueAtIndex(value, i)
                for i in range(self.cf.CFArrayGetCount(value))
            ]
        return None

    def windows(self):
        """Every prompt with its texts and buttons."""
        listing = run(["/bin/ps", "-Axww", "-o", "pid=,etime=,command="], 8) or ""
        found = []
        for line in listing.splitlines():
            number, age, command = (line.split(None, 2) + [""] * 3)[:3]
            if command.strip() != SERVICE:
                continue
            self.minutes = max(self.minutes, minutes_of(age))
            service = self.ax.AXUIElementCreateApplication(int(number))
            self.ax.AXUIElementSetMessagingTimeout(service, 3.0)
            for window in self.get(service, "AXWindows") or []:
                seen = {"texts": [], "buttons": []}
                self.read(window, seen, 0)
                found.append(seen)
        return found

    def read(self, element, seen, depth):
        if self.get(element, "AXRole") == "AXButton":
            title = self.get(element, "AXTitle") or self.get(element, "AXDescription")
            seen["buttons"].append([title or "", element])
            return
        for attribute in ("AXTitle", "AXValue", "AXDescription"):
            text = self.get(element, attribute)
            if isinstance(text, str) and text.strip() and text not in seen["texts"]:
                seen["texts"].append(text)
        if depth < 10:
            for child in self.get(element, "AXChildren") or []:
                self.read(child, seen, depth + 1)

    def deny(self):
        """Press the button that was identified, by itself and not by its place."""
        button, problem = choose(self.windows())
        if problem:
            return {"problem": problem}
        code = self.ax.AXUIElementPerformAction(button, self.name("AXPress"))
        return {"problem": f"accessibility error {code}"} if code else {"pressed": REFUSE}


def main(what):
    screen = Screen()
    may = screen.access()
    if what == "access":
        return may
    if not may["accessibility"]:
        return {"problem": "this process may not control the user interface"}
    if what == "deny":
        return screen.deny()
    # The buttons themselves mean nothing outside this process.
    windows = [
        dict(window, buttons=[[title, None] for title, _ in window["buttons"]])
        for window in screen.windows()
    ]
    return {"windows": windows, "minutes": screen.minutes}


if __name__ == "__main__":
    try:
        said = main(sys.argv[1])
    except Exception as problem:  # the gate reads only what is printed
        said = {"problem": f"{type(problem).__name__}: {problem}"}
    print(json.dumps(said))

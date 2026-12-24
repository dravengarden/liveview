"""Evidence for an app that stopped answering its debug bridge.

Everything here only observes. Each command has its own time limit, and none
of them may turn a finding into a crash of the gate.
"""
import os
import re
import subprocess
import tempfile
import time

# coreaudiod waits for tccd's answer to a question about the microphone.
WAITS_FOR_PERMISSION = re.compile(r"TCCAccessRequest|CheckTCC")
NO_ANSWER = (
    "the Mac's audio service waits for a microphone permission that nobody answers "
    "(coreaudiod: CheckTCC < tccd), so this Mac cannot decide it"
)
HEAD = 400_000  # bytes kept of one file; the main thread is at the start


def output(command, seconds):
    """What a command printed, also when it failed or took too long."""
    try:
        result = subprocess.run(
            [str(part) for part in command], stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=seconds,
        )  # fmt: skip
        return result.stdout.decode("utf-8", "replace")
    except subprocess.TimeoutExpired as late:
        return (late.stdout or b"").decode("utf-8", "replace") + "\n[timed out]\n"
    except OSError as problem:
        return f"[{problem}]\n"


def sampled(target, seconds, *prefix):
    """The call graph of a process. `sample` only writes files."""
    with tempfile.TemporaryDirectory() as directory:
        path = os.path.join(directory, "sample.txt")
        said = output(
            [*prefix, "/usr/bin/sample", target, seconds, "-mayDie", "-file", path], 25
        )
        try:
            with open(path, encoding="utf-8", errors="replace") as source:
                return source.read()
        except OSError:
            return said


def main_thread(sample):
    """The innermost functions of the main thread's busiest path in a `sample`."""
    lines = iter(sample.splitlines())
    for line in lines:
        if "com.apple.main-thread" in line:
            break
    else:
        return []
    path, depth = [], -1
    for line in lines:
        found = re.match(r"^([ +!:|]*)(\d+) (.+?)(?:  \(in |$)", line)
        if not found or "Thread_" in line:
            break
        here = len(found.group(1))
        if here <= depth:
            break  # the first path is the one with the most samples
        path.append(found.group(3).strip())
        depth = here
    return path[-6:]


def web_processes(listing):
    """Process ids of the page's renderers in the Simulator."""
    return [
        line.split()[0]
        for line in listing.splitlines()
        if "com.apple.WebKit.WebContent" in line and "Simulator" in line
    ][:2]


def report(base, udid, pid, ask, left, helper=None):
    """Write `<base>-*.log`; return what was found, and the Mac's fault or None.

    `ask(path)` tries the bridge briefly and returns whether it answered;
    `left()` is the time the gate may still spend.
    """
    begun = time.monotonic()
    answers = {path: ask(path) for path in ("/ping", "/audio", "/eval")}
    said = ", ".join(f"{path} {'answers' if ok else 'silent'}" for path, ok in answers.items())
    listing = output(["/bin/ps", "-axo", "pid=,user=,stat=,etime=,command="], 10)
    findings = [said]
    host = None

    def write(name, text):
        with open(f"{base}-{name}.log", "w", encoding="utf-8") as out:
            out.write(text[:HEAD])

    def sample(name, target, *prefix):
        text = sampled(target, 2, *prefix)
        write(name, text)
        return text

    if pid and left() > 40:
        text = sample("app-sample", pid)
        if "Call graph" not in text:
            text = sample("app-sample", pid, "/usr/bin/sudo", "-n")
        path = main_thread(text)
        findings.append("main thread in " + " < ".join(reversed(path)) if path else "no sample")
    if left() > 40:
        for number, web in enumerate(web_processes(listing), 1):
            sample(f"web{number}-sample", web)
    if left() > 45:
        predicate = f'processID == {pid or 0} OR process IN {{"mediaserverd", "audiomxd"}}'
        write("app-log", tail(output(
            ["/usr/bin/xcrun", "simctl", "spawn", udid, "log", "show", "--last", "3m",
             "--info", "--style", "compact", "--predicate", predicate], 30,
        )))  # fmt: skip
    if left() > 45:
        service = coreaudiod(listing)
        if WAITS_FOR_PERMISSION.search(service):
            host = NO_ANSWER
            findings.append(host)
        write("audio-state", audio_state(listing, service))
    if left() > 45:
        write("permission", permission(helper, os.path.dirname(base)))
    # Does it ever come back? A pause and a dead end are different findings.
    if not answers["/audio"] and not host:
        while left() > 30 and time.monotonic() - begun < 100:
            if ask("/audio"):
                findings.append(f"answered again after {time.monotonic() - begun:.0f} s more")
                break
            time.sleep(1)
        else:
            findings.append(f"still silent {time.monotonic() - begun:.0f} s later")
    return "; ".join(findings), host


def tail(text):
    return text[-HEAD:]


def coreaudiod(listing):
    """What the Mac's audio service is doing."""
    found = re.search(r"^\s*(\d+) .*/coreaudiod", listing, re.M)
    return sampled(found.group(1), 1, "/usr/bin/sudo", "-n") if found else ""


def permission(helper, directory):
    """Whether a permission question is open. It is neither answered nor changed."""
    parts = {}
    if helper:
        parts["devices and windows"] = output([helper, "status"], 10)
        # Without the right to capture, macOS would only raise another prompt.
        if "screen capture: allowed" in parts["devices and windows"]:
            pictures = os.path.join(directory, "screenshots")
            os.makedirs(pictures, exist_ok=True)
            picture = os.path.join(pictures, "mac-screen.jpg")
            output(["/usr/sbin/screencapture", "-x", "-t", "jpg", picture], 10)
    text = output(
        ["/usr/bin/log", "show", "--last", "4m", "--info", "--style", "compact",
         "--predicate", 'process == "tccd" OR (process == "UserNotificationCenter")'], 25,
    )  # fmt: skip
    telling = re.compile(
        r"Microphone|AudioCapture|AUTHREQ|prompt|coreaudiod|Simulator|liveview|timed out", re.I
    )
    parts["tccd log"] = "\n".join(
        line for line in text.splitlines() if telling.search(line)
    )[-250_000:]
    return "\n".join(f"== {name}\n{value}" for name, value in parts.items())


def audio_state(listing, service):
    """The Mac's own audio service: the Simulator plays through it."""
    parts = {
        "console user": output(["/usr/bin/stat", "-f", "%Su", "/dev/console"], 5),
        "audio processes": "\n".join(
            line for line in listing.splitlines() if re.search(r"audio|SimulatorKit", line, re.I)
        ),
        "devices": output(["/usr/sbin/system_profiler", "SPAudioDataType"], 15),
        "launchd": output(["/bin/launchctl", "print", "system/com.apple.audio.coreaudiod"], 5),
    }
    parts["coreaudiod sample"] = service[:100_000]
    parts["coreaudiod log"] = tail(output(
        ["/usr/bin/log", "show", "--last", "4m", "--style", "compact", "--predicate",
         'process == "coreaudiod"'], 25,
    ))[-150_000:]  # fmt: skip
    return "\n".join(f"== {name}\n{text}" for name, text in parts.items())

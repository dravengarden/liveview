"""Evidence for an app that stopped answering its debug bridge.

Everything here only observes. Each command has its own time limit, and none
of them may turn a finding into a crash of the gate.
"""
import glob
import os
import re
import subprocess
import tempfile
import time

# coreaudiod waits for tccd's answer to a question about the microphone.
WAITS_FOR_PERMISSION = re.compile(r"TCCAccessRequest|CheckTCC")
NO_ANSWER = (
    "the Mac's audio service waits for a microphone permission that nobody answers "
    "(asked by Apple's SimulatorTrampoline), so this Mac cannot decide it"
)
STILL_BLOCKED = (
    "the app still hangs when it starts to play, although the microphone was refused "
    "on this Mac, so this Mac cannot decide it"
)
TELLING = re.compile(r"AUTHREQ_|Microphone")
WEB_ASKED = re.compile(r"\[\d+:(\w+)\].*Launching process with config.*WebKit\.WebContent")
# What the main thread waits in when starting to play blocks it.
AUDIO = re.compile(r"^(AVF|MediaToolbox|AudioSession|AudioToolbox|CoreAudio|libAudio|caulk)")
CRASHES = "~/Library/Logs/DiagnosticReports"
APP = "LiveView"  # the name of its process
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


def main_path(sample):
    """(function, library) along the main thread's busiest path in a `sample`."""
    lines = iter(sample.splitlines())
    for line in lines:
        if "com.apple.main-thread" in line:
            break
    else:
        return []
    path, depth = [], -1
    for line in lines:
        found = re.match(r"^([ +!:|]*)(\d+) (.+?)(?:  \(in ([^)]*)\)|$)", line)
        if not found or "Thread_" in line:
            break
        here = len(found.group(1))
        if here <= depth:
            break  # the first path is the one with the most samples
        path.append((found.group(3).strip(), found.group(4) or ""))
        depth = here
    return path


def main_thread(sample):
    """The innermost functions of that path."""
    return [function for function, _ in main_path(sample)][-6:]


def in_audio(sample):
    """Whether the main thread is inside the system's audio or media libraries."""
    return any(AUDIO.match(library) for _, library in main_path(sample))


def app_sample(pid):
    """The call graph of the app; it may take more rights than the gate has."""
    text = sampled(pid, 2)
    return text if "Call graph" in text else sampled(pid, 2, "/usr/bin/sudo", "-n")


def web_processes(listing, kind="WebContent"):
    """(process id, state) of WebKit's processes in the Simulator, the newest two.

    WebContent draws the page; Networking also answers its questions about storage.
    """
    found = [
        line.split()
        for line in listing.splitlines()
        if f"com.apple.WebKit.{kind}" in line and "Simulator" in line
    ]
    return [(words[0], words[2]) for words in found][-2:]


def report(base, udid, pid, ask, left):
    """Write `<base>-*.log`; return what was found, and the Mac's fault or None.

    `ask(path)` tries the bridge briefly and returns whether it answered;
    `left()` is the time the gate may still spend.
    """
    begun = time.monotonic()
    started = None
    answers = {path: ask(path) for path in ("/ping", "/audio", "/eval")}
    said = ", ".join(f"{path} {'answers' if ok else 'silent'}" for path, ok in answers.items())
    listing = output(["/bin/ps", "-axo", "pid=,user=,stat=,etime=,command="], 10)
    findings = [said]
    host = None
    # With their ages, which date everything that was started lately.
    with open(f"{base}-processes.log", "w", encoding="utf-8") as out:
        out.write(listing[:HEAD])

    def write(name, text):
        with open(f"{base}-{name}.log", "w", encoding="utf-8") as out:
            out.write(text[:HEAD])

    if pid and left() > 40:
        text = app_sample(pid)
        write("app-sample", text)
        path = main_thread(text)
        findings.append("main thread in " + " < ".join(reversed(path)) if path else "no sample")
    for name, kind in (("web", "WebContent"), ("network", "Networking")):
        for number, (process, state) in enumerate(web_processes(listing, kind), 1):
            if state.startswith("U"):
                findings.append(f"WebKit's {kind} process {process} waits in the kernel")
            if left() > 40:
                write(f"{name}{number}-sample", sampled(process, 2))
    if left() > 45:
        predicate = f'processID == {pid or 0} OR process IN {{"mediaserverd", "audiomxd"}}'
        said = output(
            ["/usr/bin/xcrun", "simctl", "spawn", udid, "log", "show", "--last", "3m",
             "--info", "--style", "compact", "--predicate", predicate], 30,
        )  # fmt: skip
        started = web_start(said)
        write("app-log", both_ends(said))
    if left() > 45:
        service = coreaudiod(listing)
        write("audio-state", audio_state(listing, service))
        # `sample` sometimes gives up on coreaudiod; tccd's log says it as well.
        asked = permission()
        write("permission", "\n".join(
            line for line in asked.splitlines() if TELLING.search(line)
        ))  # fmt: skip
        if WAITS_FOR_PERMISSION.search(service) or unanswered(asked):
            host = NO_ANSWER
            findings.append(host)
    # Does it ever come back? A pause and a dead end are different findings.
    if not answers["/audio"] and not host:
        while left() > 30 and time.monotonic() - begun < 100:
            if ask("/audio"):
                findings.append(f"answered again after {time.monotonic() - begun:.0f} s more")
                break
            time.sleep(1)
        else:
            findings.append(f"still silent {time.monotonic() - begun:.0f} s later")
    return "; ".join(findings), host, started


def absent(base, udid, pid, launch, port, left):
    """Why nothing listens in an app that was launched; details go to `<base>-*.log`.

    `launch` is what `Device.launch` recorded: when, its answer, and its failed tries.
    """

    def write(name, text):
        with open(f"{base}-{name}.log", "w", encoding="utf-8") as out:
            out.write(text[:HEAD])

    ago = time.time() - launch["at"]
    findings = [f"launched {ago:.0f} s ago ({launch['said'] or 'no answer'})"]
    if launch["refused"]:
        findings.append(f"after {len(launch['refused'])} refused launches")
    listing = output(["/bin/ps", "-axo", "pid=,user=,stat=,etime=,command="], 10)
    alive = next((line.split()[2] for line in listing.splitlines()
                  if line.split()[:1] == [str(pid)]), None)  # fmt: skip
    findings.append(f"process {pid} is alive ({alive})" if alive else f"process {pid} is gone")
    listens = output(["/usr/sbin/lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN"], 10)
    holder = re.search(r"^(\S+)\s+(\d+) .*\(LISTEN\)", listens, re.M)
    findings.append(f"port {port} is open in {' '.join(holder.groups())}" if holder
                    else f"port {port} is not open")  # fmt: skip
    jobs = output(["/usr/bin/xcrun", "simctl", "spawn", udid, "launchctl", "list"], 10)
    write("launch", "\n".join([
        f"launch: {launch}", "== launchctl list (pid, last exit status, label)", jobs,
        "== lsof", listens, "== ps", listing,
    ]))  # fmt: skip
    crashes = crash_reports(launch["at"])
    if crashes:
        findings.append(f"CRASHED: {crashes[-1][0]}")
        write("crash", "\n".join(text for _, text in crashes))
    elif not alive:
        findings.append("no crash report")
    if alive and left() > 40:
        text = app_sample(pid)
        write("app-sample", text)
        path = main_thread(text)
        findings.append("main thread in " + " < ".join(reversed(path)) if path else "no sample")
    if left() > 45:
        # The system's own processes say why they did not start the app or ended it.
        predicate = f'process == "{APP}" OR eventMessage CONTAINS "stormbird.liveview"'
        write("app-log", both_ends(output(
            ["/usr/bin/xcrun", "simctl", "spawn", udid, "log", "show", "--last", "2m",
             "--info", "--style", "compact", "--predicate", predicate], 30,
        )))  # fmt: skip
    return "; ".join(findings)


def crash_reports(since):
    """(summary, text) of the app's crash reports written after `since`, oldest first."""
    found = []
    for path in glob.glob(os.path.join(os.path.expanduser(CRASHES), f"{APP}*")):
        try:
            written = os.stat(path).st_mtime
            if written < since:
                continue
            with open(path, encoding="utf-8", errors="replace") as source:
                text = source.read(HEAD)
        except OSError:
            continue
        kind = re.search(r'"exception"\s*:\s*\{([^}]*)\}', text)
        what = " ".join(re.findall(r':\s*"([^"]*)"', kind.group(1))) if kind else "no exception"
        found.append((written, f"{os.path.basename(path)} {what}"[:200], text))
    return [one[1:] for one in sorted(found)]


def tail(text):
    return text[-HEAD:]


def both_ends(text):
    """The end of a long log tells what happened last, its start how it began."""
    if len(text) <= HEAD:
        return text
    return f"{text[: HEAD // 2]}\n[shortened]\n{text[-HEAD // 2 :]}"


def web_start(log):
    """How WebKit's web process started last, or None if the log does not show it.

    `asked` is in seconds of the day. `launched` is how long the system took to
    create the process; threads of the system's own library log both ends.
    `spoke` is the time to its first word. The app's main thread passes that on,
    so a late one may also be the app's fault and proves nothing about the Mac.
    """
    lines = log.splitlines()
    stamp = re.compile(r"^\d{4}-\d\d-\d\d (\d\d):(\d\d):(\d\d\.\d+)")

    def seconds(line):
        hours, minutes, rest = map(float, stamp.match(line).groups())
        return hours * 3600 + minutes * 60 + rest

    lines = [line for line in lines if stamp.match(line)]
    last = None
    for at, line in enumerate(lines):
        asked = WEB_ASKED.search(line)
        if not asked:
            continue
        # The thread that asked for the process also reports its number.
        mark = re.compile(rf"\[\d+:{asked.group(1)}\].*Launched process with PID: (\d+)")
        done = next((n for n in range(at, len(lines)) if mark.search(lines[n])), None)
        if done is None:
            last = None
            continue
        word = f"WebContent[{mark.search(lines[done]).group(1)}]"
        first = next((n for n in range(at, len(lines)) if word in lines[n]), None)
        begun = seconds(line)
        launched, spoke = (
            None if n is None else round((seconds(lines[n]) - begun) % 86400, 2)
            for n in (done, first)
        )
        last = {"asked": begun, "launched": launched, "spoke": spoke}
    return last


def coreaudiod(listing):
    """What the Mac's audio service is doing."""
    found = re.search(r"^\s*(\d+) .*/coreaudiod", listing, re.M)
    return sampled(found.group(1), 1, "/usr/bin/sudo", "-n") if found else ""


def permission():
    """What macOS asked about the microphone. It is neither answered nor changed."""
    return output(
        ["/usr/bin/log", "show", "--last", "4m", "--info", "--style", "compact",
         "--predicate", 'process == "tccd"'], 25,
    )  # fmt: skip


def nobody_answers():
    """NO_ANSWER if the Mac's audio service waits for a person now, else None."""
    listing = output(["/bin/ps", "-axo", "pid=,user=,stat=,etime=,command="], 10)
    waits = WAITS_FOR_PERMISSION.search(coreaudiod(listing)) or unanswered(permission())
    return NO_ANSWER if waits else None


def unanswered(text):
    """Whether tccd's log ends with an open question about the microphone."""
    waiting = set()
    for line in text.splitlines():
        found = re.search(r"AUTHREQ_(PROMPTING|RESULT): msgID=([\d.]+)", line)
        if not found:
            continue
        kind, number = found.groups()
        if kind == "RESULT":
            waiting.discard(number)
        elif "service=kTCCServiceMicrophone" in line:
            waiting.add(number)
    return bool(waiting)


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

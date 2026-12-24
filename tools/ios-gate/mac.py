"""Is it the Mac that stands still, or the page?

A watch runs beside every suite. It sleeps a little and looks how late it woke,
and now and then starts a program that does nothing. Neither involves the
Simulator or the reader, so when they are late, the Mac is. `facts` adds what
explains it: display, power, load, memory and the busiest processes.

Everything here observes. The one thing it changes is that `caffeinate` keeps a
display awake that is asleep or may fall asleep during the call.
"""
import ctypes
import json
import os
import re
import subprocess
import sys
import threading
import time

BEAT = 0.25  # seconds between two looks at the clock
SPAWN_EVERY = 10  # seconds between two starts of a program
LATE = 3.0  # seconds a beat may be late before the Mac counts as stalled
SLOW_SPAWN = 5.0  # seconds; a program that does nothing takes milliseconds
SLOW_START = 10.0  # seconds to create WebKit's web process; it takes less than one
IDLE = 50  # percent of all cores that are free on a Mac at rest
SAMPLES = 400  # lines of load kept in the record

# In a process of its own: CoreGraphics is not made for one without a session.
DISPLAY = """
import ctypes, json
cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
cg.CGMainDisplayID.restype = ctypes.c_uint32
main = cg.CGMainDisplayID()
count = ctypes.c_uint32()
cg.CGGetOnlineDisplayList(0, None, ctypes.byref(count))
asleep = bool(cg.CGDisplayIsAsleep(ctypes.c_uint32(main))) if main else None
print(json.dumps({'main': main, 'online': count.value, 'asleep': asleep}))
"""


def ask(command, seconds=8, left=lambda: 3600.0):
    """What a command printed, or why it did not."""
    seconds = min(seconds, left() - 5)
    if seconds < 1:
        return "[no time left to ask]"
    try:
        done = subprocess.run(
            command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, timeout=seconds,
        )  # fmt: skip
        return done.stdout.decode("utf-8", "replace").strip()
    except subprocess.TimeoutExpired:
        return f"[no answer in {seconds} s]"
    except OSError as problem:
        return f"[{problem}]"


def display(left=lambda: 3600.0):
    said = ask([sys.executable, "-I", "-c", DISPLAY], left=left)
    try:
        return json.loads(said)
    except ValueError:
        return {"asleep": None, "problem": said[-200:]}


def facts(left=lambda: 3600.0):
    """The state of the Mac now, within the time that is `left()`."""

    def say(*command):
        return ask(list(command), left=left)

    commands = say("/bin/ps", "-axo", "etime=,command=").splitlines()
    listing = say("/bin/ps", "-Aro", "pcpu=,pmem=,etime=,stat=,comm=")
    events = say("/usr/bin/pmset", "-g", "log").splitlines()
    return {
        "at": time.strftime("%H:%M:%S"),
        "display": display(left),
        "power": say("/usr/bin/pmset", "-g"),
        "assertions": say("/usr/bin/pmset", "-g", "assertions")[:3000],
        "power_events": [
            line for line in events if re.search(r"Display is turned|\bSleep\b|\bWake\b", line)
        ][-8:],
        "thermal": say("/usr/bin/pmset", "-g", "therm"),
        "load": list(os.getloadavg()),
        "cores": os.cpu_count(),
        "memory": say("/usr/bin/memory_pressure", "-Q"),
        "pressure_and_swap": say(
            "/usr/sbin/sysctl", "kern.memorystatus_vm_pressure_level", "vm.swapusage"
        ),
        "pages": say("/usr/bin/vm_stat"),
        "busiest": listing.splitlines()[:12],
        # Each running simulator has one launchd_sim, whose arguments name it.
        "simulators": [
            f"{line.split()[0]} {found.group(1)}"
            for line in commands
            if (found := re.search(r"launchd_sim .*/Devices/([0-9A-F-]{36})/", line))
        ],
        "log_streams": [
            line.strip()[:200] for line in commands if re.search(r"/log stream\b", line)
        ],
        "simulator_window": "/Simulator.app/" in listing,
    }


def activity(left=lambda: 3600.0):
    """(load of the last minute, percent of the cores idle in the last second).

    The load average falls only slowly after the work is done, and on this kind of
    VM it reaches hundreds while everything answers at once. Idle time does not lag.
    """
    said = ask(["/usr/bin/top", "-l", "2", "-s", "1", "-n", "0"], 15, left)
    idle = re.findall(r"CPU usage:.*?([\d.]+)% idle", said)
    return round(os.getloadavg()[0], 1), float(idle[-1]) if len(idle) > 1 else None


def ticks():
    """(all, idle) time of all cores since boot, in ticks, or None."""
    try:
        library = ctypes.CDLL(None)
        library.mach_host_self.restype = ctypes.c_uint32
        found, count = (ctypes.c_uint32 * 4)(), ctypes.c_uint32(4)
        host = ctypes.c_uint32(library.mach_host_self())
        # 3 is HOST_CPU_LOAD_INFO: user, system, idle, nice.
        if library.host_statistics(host, 3, found, ctypes.byref(count)):
            return None
        return sum(found), found[2]
    except (AttributeError, OSError):
        return None


def usage(left=lambda: 3600.0):
    """What the Mac has done since it booted; two of these tell what it did between."""
    processes = {}
    for line in ask(["/bin/ps", "-Axo", "pid=,time=,comm="], left=left).splitlines():
        found = re.match(r"\s*(\d+)\s+(\d+):([\d:.]+)\s+(.+)", line)
        if found:
            seconds = float(found.group(2))
            for part in found.group(3).split(":"):
                seconds = seconds * 60 + float(part)
            processes[found.group(1)] = (seconds, os.path.basename(found.group(4)))
    # For each disk: KB per transfer, transfers, MB.
    last = ask(["/usr/sbin/iostat", "-Id"], left=left).splitlines()[-1:]
    numbers = re.findall(r"[\d.]+", last[0]) if last and re.match(r"[\d.\s]+$", last[0]) else []
    return {
        "at": time.monotonic(), "ticks": ticks(), "processes": processes,
        "disk": sum(map(float, numbers[2::3])) if numbers else None,
    }  # fmt: skip


def spent(before, after):
    """What the Mac did between two records of `usage`.

    A process that ended meanwhile is in none of them; only `idle` includes it.
    """
    took = {}
    for number, (seconds, name) in after["processes"].items():
        earlier = before["processes"].get(number, (0, name))
        # A number that was given to another program counts from its start.
        took[name] = took.get(name, 0) + seconds - (earlier[0] if earlier[1] == name else 0)
    busiest = sorted(took.items(), key=lambda one: -one[1])[:8]
    idle = None
    if before["ticks"] and after["ticks"]:
        total, free = ((b - a) % 2**32 for a, b in zip(before["ticks"], after["ticks"]))
        idle = round(100 * free / total, 1) if total else None
    known = before["disk"] is not None and after["disk"] is not None
    return {
        "seconds": round(after["at"] - before["at"], 1), "idle": idle,
        "disk_mb": round(after["disk"] - before["disk"], 1) if known else None,
        "busiest": [(name, round(seconds, 1)) for name, seconds in busiest if seconds >= 0.05],
    }  # fmt: skip


def follow(watch, left=lambda: 3600.0):
    """Start to follow the Mac; the function returned tells what it did since.

    It asks only before and after, so it takes no time from what is measured.
    """
    before = usage(left)

    def finish():
        found = spent(before, usage(left))
        late, program = watch.worst(before["at"])
        return dict(found, load=round(os.getloadavg()[0], 1), late_s=late, program_s=program)

    return finish


def at_rest(samples):
    """Whether the last three samples of `activity` show a Mac with time to spare."""
    last = samples[-3:]
    return len(last) == 3 and all(
        load < (os.cpu_count() or 1) if idle is None else idle >= IDLE for load, idle in last
    )


def may_sleep(found):
    """Whether the display sleeps, or its timer allows it to."""
    timer = re.search(r"^\s*displaysleep\s+(\d+)", found["power"], re.M)
    return found["display"].get("asleep") is True or bool(timer and int(timer.group(1)))


class Watch:
    """Notices when the Mac itself stands still."""

    def __init__(self, spawn=("/usr/bin/true",), quiet=False):
        """`quiet` starts no programs, for a suite that measures frames."""
        self.spawn = None if quiet else spawn
        self.late = []  # (monotonic time of waking, seconds too late)
        self.slow = []  # (monotonic time of the end, seconds it took)
        self.load = []
        self.done = threading.Event()
        self.lock = threading.Lock()
        self.threads = [threading.Thread(target=self.beat, daemon=True)]
        self.threads.append(threading.Thread(target=self.sample, daemon=True))

    def start(self):
        for thread in self.threads:
            thread.start()
        return self

    def stop(self):
        self.done.set()

    def beat(self):
        # Wall time: the monotonic clock of macOS stands still while it sleeps.
        before = time.time()
        while not self.done.wait(BEAT):
            now = time.time()
            late = now - before - BEAT
            if late > 0.5:
                with self.lock:
                    self.late.append((time.monotonic(), late))
            before = now

    def sample(self):
        while True:
            begun, took = time.monotonic(), None
            if self.spawn:
                ask(list(self.spawn), 60)
                took = round(time.monotonic() - begun, 2)
                with self.lock:
                    self.slow.append((time.monotonic(), took))
            late = self.worst(begun - SPAWN_EVERY)[0]
            with self.lock:
                # Beside the load, whether anything had to wait because of it.
                now = time.strftime("%H:%M:%S")
                self.load.append((now, round(os.getloadavg()[0], 1), took, late))
                del self.load[:-SAMPLES]
            if self.done.wait(SPAWN_EVERY):
                return

    def worst(self, since):
        """(latest beat, slowest start of a program) after a monotonic time."""
        with self.lock:
            return tuple(
                round(max((s for at, s in seen if at >= since), default=0.0), 2)
                for seen in (self.late, self.slow)
            )

    def stalled(self, since):
        """Proof that the Mac stood still after `since`, in words, or None."""
        late, slow = self.worst(since)
        if late >= LATE:
            return f"this Mac stood still for {late:.0f} s, the gate's own clock included"
        if slow >= SLOW_SPAWN:
            return f"this Mac needed {slow:.0f} s to start a program that does nothing"
        return None


def verdict(watch, since, found, pulse, web_start):
    """Why the Mac, and not the reader, is behind a failure; None without proof.

    High load or slow answers are no proof: they stay in the record, and the
    failure stays a failure.
    """
    proof = watch.stalled(since)
    if proof:
        return proof
    # Not when it first spoke: the app's main thread has a part in that.
    asked, took = (web_start["asked"], web_start["launched"]) if web_start else (0, 0)
    now = time.localtime()
    today = now.tm_hour * 3600 + now.tm_min * 60 + now.tm_sec
    # Only a start within the step that failed explains it.
    if took >= SLOW_START and (today - asked) % 86400 <= time.monotonic() - since + 2:
        return f"this Mac needed {took:.0f} s to create WebKit's web process"
    if found["display"].get("asleep") and isinstance(pulse, dict) and pulse.get("frames") == 0:
        return "the Mac's display sleeps and the page gets no frames"
    return None

"""Child processes that never outlive the gate."""
import os
import signal
import subprocess
import threading
import time


class OutOfBudget(Exception):
    """Not enough time left in this call; the next call continues."""


class Children:
    """Every child gets its own process group, so its children stop with it."""

    def __init__(self):
        self.running = []
        self.lock = threading.RLock()

    def start(self, command, stdout, env=None, cwd=None, stop=signal.SIGTERM):
        process = subprocess.Popen(
            [str(part) for part in command],
            stdin=subprocess.DEVNULL, stdout=stdout, stderr=subprocess.STDOUT,
            env=env, cwd=cwd, start_new_session=True,
        )  # fmt: skip
        process.stop_signal = stop
        with self.lock:
            self.running.append(process)
        return process

    def stop(self, process, patience=8):
        with self.lock:
            if process in self.running:
                self.running.remove(process)
        for number, seconds in ((process.stop_signal, patience), (signal.SIGKILL, 3)):
            try:
                os.killpg(process.pid, number)
            except (ProcessLookupError, PermissionError):
                pass
            try:
                process.wait(seconds)
            except subprocess.TimeoutExpired:
                continue
            if number == signal.SIGKILL:
                return
        # The leader is gone; make sure that its group is, too.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass

    def stop_all(self):
        with self.lock:
            remaining = list(reversed(self.running))
        for process in remaining:
            self.stop(process, patience=4)

    def run(self, command, log, seconds, env=None, cwd=None):
        """Run a build command; raise OutOfBudget when it needs more time."""
        with open(log, "ab") as out:
            out.write(("$ " + " ".join(map(str, command)) + "\n").encode())
            out.flush()
            process = self.start(command, out, env=env, cwd=cwd)
            deadline = time.monotonic() + seconds
            while process.poll() is None:
                if time.monotonic() > deadline:
                    self.stop(process)
                    raise OutOfBudget(os.path.basename(str(command[0])))
                time.sleep(0.2)
            with self.lock:
                if process in self.running:
                    self.running.remove(process)
        if process.returncode:
            raise RuntimeError(
                f"{os.path.basename(str(command[0]))} failed with "
                f"{process.returncode}: {last_error(log)}"
            )


def last_error(log, limit=300):
    """The most telling line near the end of a log."""
    with open(log, encoding="utf-8", errors="replace") as source:
        lines = [line.strip() for line in source.readlines()[-400:] if line.strip()]
    for line in lines:
        if line.startswith(("error", "Error", "fatal", "FATAL")) or " error: " in line:
            return line[:limit]
    return lines[-1][:limit] if lines else "no output"

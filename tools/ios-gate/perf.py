"""The measured interactions, old bundle against new bundle.

Every case is one loop that a person repeats: `prepare` brings the reader to
the starting point, `step` is repeated until enough frames are recorded.
"""
import statistics
import time

import library
from page import PAUSE, PLAY, PLAYBACK, READER, Missing

LONG = f"{library.LONG_BOOK}/01-chapter.md"
SPOKEN = f"{library.AUDIO_BOOKS[0]}/01-chapter.spoken.md"
SECONDS = 11.0
# On the shelf before the next tap. The old bundle never tells the shell that the shelf
# has painted, so the shell holds back touches for 1.2 s; both bundles wait longer.
SHELF_REST = 1.5
FRAMES = 600
SLOWEST_CASE = 60  # seconds that must be left before a case starts


# What the page received of a tap, to tell a lost touch from a lost click.
WATCH_TOUCH = """
if (!globalThis.__touch) {
  globalThis.__touch = [];
  for (const kind of ['pointerdown', 'pointerup', 'pointercancel', 'click'])
    addEventListener(kind, (event) => __touch.push(kind), { capture: true, passive: true });
}
__touch.length = 0;
"""


class Cases:
    def __init__(self, page):
        self.page = page

    # Shelf

    def idle_prepare(self):
        self.page.shelf()

    def idle(self, _):
        time.sleep(1)

    shelf_prepare = idle_prepare

    def shelf(self, turn):
        self.page.flick(up=(turn // 4) % 2 == 0)
        time.sleep(0.55)

    def search_prepare(self):
        self.page.shelf()
        self.page.tap("label:Search all content")
        time.sleep(1.5)

    def search(self, turn):
        word = ("compil", "physic", "memory")[turn % 3]
        for letter in word:
            self.page.device.type(letter)
        time.sleep(0.4)
        for _ in word:
            self.page.device.type("\b")

    def sheets_prepare(self):
        self.page.launch()
        time.sleep(4)
        self.page.shelf()

    def sheets(self, _):
        page = self.page
        page.tap("label:Sort & Filter")
        time.sleep(0.7)
        for _ in range(2):
            page.tap("text:guide · ")
            time.sleep(0.4)
        page.dismiss()
        page.tap("label:Current location")
        time.sleep(0.7)
        page.dismiss()

    openclose_prepare = idle_prepare

    def openclose(self, _):
        page = self.page
        page.tap("text:" + page.first_book)
        page.wait(f"(document.querySelector('{READER}')?.textContent||'').length > 400")
        time.sleep(0.9)
        self.edge_swipe()
        page.wait("document.querySelector('[aria-label=\"Sort & Filter\"]')")
        time.sleep(SHELF_REST)

    # Reader

    def edge_swipe(self):
        page = self.page
        page.drag(3, page.height * 0.5, page.width * 0.75, page.height * 0.5, 0.22)

    def reader_prepare(self):
        self.page.open(LONG)
        time.sleep(1.5)

    def reader(self, turn):
        self.page.flick(up=(turn // 8) % 2 == 0)
        time.sleep(0.55)

    drawer_prepare = reader_prepare

    def drawer(self, _):
        page = self.page
        middle = page.height * 0.45
        page.drag(page.width * 0.2, middle, page.width * 0.85, middle, 0.35)
        time.sleep(0.7)
        page.tap("label:Close navigation")
        time.sleep(0.6)

    chapter_prepare = reader_prepare

    def chapter(self, turn):
        """Change between a short and the long chapter from the contents."""
        page = self.page
        page.tap("label:Open navigation")
        time.sleep(0.7)
        page.tap("text:Chapter 2" if turn % 2 == 0 else "text:A long chapter")
        time.sleep(1.6)

    def edgeback_prepare(self):
        self.page.shelf()

    def edgeback(self, _):
        page = self.page
        page.open(LONG)
        self.edge_swipe()
        page.wait("document.querySelector('[aria-label=\"Sort & Filter\"]')")
        time.sleep(0.8)

    # Playback

    def transport_prepare(self):
        self.page.open(SPOKEN, "audio")
        self.page.play()

    def transport(self, _):
        page = self.page
        page.tap(PAUSE)
        time.sleep(0.7)
        page.tap(PLAY)
        time.sleep(0.9)
        page.tap("label:Forward 15 seconds")
        time.sleep(0.4)
        page.tap("label:Back 15 seconds")
        time.sleep(0.4)
        box = page.box("label:Seek")
        if box:
            y = box["y"] + box["h"] / 2
            x = box["x"] + box["w"] / 2
            page.drag(x, y, min(page.width - 90, x + 80), y, 0.4)
            time.sleep(0.4)

    follow_prepare = transport_prepare

    def follow(self, turn):
        """Scroll while narration marks sentences, then return to it."""
        page = self.page
        page.flick(up=turn % 2 == 0, reach=0.3)
        time.sleep(1.2)

    def followlong_prepare(self):
        self.page.stop_playback()
        self.page.open(LONG)
        self.page.play(45)

    followlong = follow

    def psheet_prepare(self):
        self.page.open(SPOKEN, "audio")
        self.page.play()

    def psheet(self, turn):
        page = self.page
        page.js(WATCH_TOUCH)
        page.tap(PLAYBACK)
        time.sleep(0.8)
        if not page.dialog():
            time.sleep(1.5)
            late = page.dialog() is not None
            seen = page.js("return __touch.join(' ')") or "no event"
            raise Missing(
                f"no playback sheet after tap {turn + 1} (late: {late}; page saw: {seen})"
            )
        page.dismiss()

    nextch_prepare = transport_prepare

    def nextch(self, turn):
        forward = turn % 4 < 3
        self.page.tap("label:Next chapter" if forward else "label:Previous chapter")
        time.sleep(1.5)

    # Settings

    def themefont_prepare(self):
        page = self.page
        page.open(LONG)
        page.tap("label:Open navigation")
        time.sleep(0.9)
        page.tap("label:Settings")
        time.sleep(1.2)

    def themefont(self, _):
        for choice in ("Dark", "Light", "Auto"):
            self.page.tap("text:" + choice)
            time.sleep(0.9)


ALL = (
    "idle shelf search sheets openclose reader drawer chapter edgeback "
    "transport follow followlong psheet nextch themefont"
).split()
SOUND = ("transport", "follow", "followlong", "psheet", "nextch")

PLANS = (  # device, load, cases, runs
    ("iphone", "quiet", ALL, 3),
    ("ipad", "quiet", "idle shelf reader drawer chapter edgeback followlong psheet".split(), 3),
    ("ipad", "load", "shelf reader chapter transport followlong psheet".split(), 3),
)  # fmt: skip


def percentile(ordered, share):
    return ordered[min(len(ordered) - 1, int(len(ordered) * share))] if ordered else 0


def summary(gaps, loops):
    ordered = sorted(gaps)
    return {
        "frames": len(ordered),
        "loops": loops,
        "p50": percentile(ordered, 0.5),
        "p95": percentile(ordered, 0.95),
        "p99": percentile(ordered, 0.99),
        "max": ordered[-1] if ordered else 0,
        "over50": sum(1 for gap in ordered if gap > 50),
        # Time lost to gaps longer than one frame, for all loops together.
        "late": round(sum(gap - 16.7 for gap in ordered if gap > 25), 1),
    }


def measure(page, name):
    """Run one case and return its frames; a flow that breaks is an error."""
    cases = Cases(page)
    getattr(cases, name + "_prepare")()
    time.sleep(0.6)
    page.js("return __gate.start()")
    begun = time.monotonic()
    loops, error = 0, None
    try:
        while time.monotonic() - begun < SECONDS or (
            loops * 60 < FRAMES and time.monotonic() - begun < 2 * SECONDS
        ):
            getattr(cases, name)(loops)
            loops += 1
    except Missing as problem:
        error = str(problem)
    recorded = page.js("return __gate.stop()")
    result = summary(recorded["gaps"], loops)
    result["gaps"] = recorded["gaps"]
    if recorded["errors"]:
        result["page_errors"] = recorded["errors"][:4]
    if error:
        result["error"] = error
    return result


def reset_reader(page):
    """Forget what the last run left in the reader, but keep its content."""
    page.js(
        """for (const key of Object.keys(localStorage))
             if (/^lv-(theme|font|audio|resume|page|scale|reading|lang)|^lv:/.test(key))
               localStorage.removeItem(key);
           indexedDB.deleteDatabase('shared-utils-sync');"""
    )


def median(values):
    return statistics.median(values) if values else 0


def broken(problem):
    """The result of a run that could not even start."""
    return {
        "frames": 0, "loops": 0, "p50": 0, "p95": 0, "p99": 0, "max": 0,
        "over50": 0, "late": 0, "gaps": [], "error": f"set-up: {problem}"[:300],
    }  # fmt: skip


def skipped(reason):
    """The result of a run that this Mac cannot make."""
    return {**broken("no sound"), "skipped": reason}


def compare(results):
    """Judge the finished runs. Returns (rows, failures, remarks)."""
    rows, failures, remarks = [], [], []
    groups = {}
    for key, value in results.items():
        device, load, case, side, run = key.split("/")
        groups.setdefault((device, load, case), {}).setdefault(side, {})[run] = value
    for (device, load, case), sides in groups.items():
        row = {"device": device, "load": load, "case": case}
        usable = {}
        for side in ("old", "new"):
            runs = sides.get(side, {})
            good = [r for r in runs.values() if not r.get("error") and r["frames"] > 200]
            usable[side] = good
            row[side] = {
                "runs": len(good),
                "p50": median([r["p50"] for r in good]),
                "p95": median([r["p95"] for r in good]),
                "p99": median([r["p99"] for r in good]),
                "max": [r["max"] for r in good],
                "over50_per_loop": round(
                    median([r["over50"] / max(1, r["loops"]) for r in good]), 2
                ),
                "late_per_loop": round(
                    median([r["late"] / max(1, r["loops"]) for r in good])
                ),
                "errors": [e for r in runs.values() for e in r.get("lost", [])],
            }
        rows.append(row)
        old, new = row["old"], row["new"]
        where = f"{device} {load} {case}"
        if len(usable["old"]) < 2 or len(usable["new"]) < 2:
            if not any(r.get("skipped") for runs in sides.values() for r in runs.values()):
                failures.append(f"{where}: too few complete runs")
            continue
        if len(new["errors"]) > len(old["errors"]):
            failures.append(f"{where}: {new['errors'][0]}")
        # A run-to-run difference is noise; the medians must differ by more
        # than a frame and by a clear share before the new bundle is blamed.
        later = new["late_per_loop"] - old["late_per_loop"]
        for name, slack, share in (("p95", 9, 1.3), ("p99", 17, 1.3)):
            if new[name] <= max(old[name] + slack, old[name] * share):
                continue
            change = f"{where}: {name} {old[name]:.0f} -> {new[name]:.0f} ms"
            # One long gap split into shorter ones moves p99, because more of
            # the frames are gaps, although nothing takes longer.
            if name == "p99" and later <= 5 and max(new["max"]) <= max(old["max"]):
                remarks.append(
                    f"{change}, but not later: {old['late_per_loop']} -> "
                    f"{new['late_per_loop']} ms per loop, longest gap "
                    f"{max(old['max']):.0f} -> {max(new['max']):.0f} ms"
                )
            else:
                failures.append(change)
        if later > max(50, old["late_per_loop"] * 0.3):
            failures.append(
                f"{where}: late by {old['late_per_loop']} -> {new['late_per_loop']} ms per loop"
            )
        if min(new["max"]) > max(old["max"]) * 1.25 and min(new["max"]) > 50:
            failures.append(
                f"{where}: longest gap {max(old['max']):.0f} -> {min(new['max']):.0f} ms"
            )
        # Many gaps in every loop without a transition mean a periodic pattern.
        if case in ("idle", "reader", "follow", "followlong") and new["over50_per_loop"] > 2:
            failures.append(f"{where}: {new['over50_per_loop']} gaps over 50 ms per loop")
        elif new["over50_per_loop"] >= 1:
            remarks.append(
                f"{where}: gaps over 50 ms per loop {old['over50_per_loop']} -> "
                f"{new['over50_per_loop']}, longest {max(new['max']):.0f} ms"
            )
    return rows, failures, remarks


def table(rows):
    lines = ["device load case | old p95/p99/max/>50 per loop/late ms per loop | new"]
    for row in rows:
        cells = [
            f"{row[s]['p95']:.0f}/{row[s]['p99']:.0f}/"
            f"{max(row[s]['max'] or [0]):.0f}/{row[s]['over50_per_loop']}/{row[s]['late_per_loop']} "
            f"(n={row[s]['runs']})"
            for s in ("old", "new")
        ]
        lines.append(f"{row['device']} {row['load']} {row['case']} | {' | '.join(cells)}")
    return "\n".join(lines) + "\n"


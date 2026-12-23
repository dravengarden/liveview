"""What has to work, apart from how smoothly it moves.

Each function check gets a page and returns a short remark, raises
AssertionError when the reader is wrong, or raises Unclear when the Simulator
cannot decide.
"""
import json
import time

import library
from page import PLAYBACK, READER, Missing

LONG = f"{library.LONG_BOOK}/01-chapter.md"
SPOKEN = f"{library.AUDIO_BOOKS[0]}/01-chapter.spoken.md"


PROGRESS_DELAY = 1.5  # seconds


class Unclear(Exception):
    """The Simulator cannot decide this check; a person must."""


def expect(condition, message):
    if not condition:
        raise AssertionError(message)


def scroll_reader(page, share):
    """Go to a share of the chapter by script, then move by a real touch."""
    page.js(
        f"const e = document.querySelector('{READER}');"
        f"e.scrollTop = {share} * (e.scrollHeight - e.clientHeight)"
    )
    time.sleep(0.5)
    page.drag(
        page.width * 0.5, page.height * 0.6, page.width * 0.5, page.height * 0.5, 0.3, 0.2
    )
    time.sleep(2.5)
    return page.reader_share()


def edge_back(page):
    page.drag(3, page.height * 0.5, page.width * 0.75, page.height * 0.5, 0.22)


def first_paint(page, _):
    """A cold start paints with the stored theme and text size at once."""
    page.shelf()
    page.tap("label:Settings")
    time.sleep(1)
    page.tap("text:Dark")
    time.sleep(0.8)
    page.dismiss()
    settled = page.js("return getComputedStyle(document.body).backgroundColor")
    size = page.js("return getComputedStyle(document.documentElement).fontSize")
    try:
        page.launch()
        time.sleep(1.5)
        frames = [f for f in page.js("return __gate.boot") if f["app"]]
        now = page.js("return getComputedStyle(document.body).backgroundColor")
    finally:
        page.shelf()
        page.tap("label:Settings")
        time.sleep(1)
        page.tap("text:Auto")
        time.sleep(0.6)
        page.dismiss()
    expect(now == settled, f"background {settled} became {now} after a cold start")
    expect(frames, "no frame of the app was recorded")
    wrong = [f for f in frames if f["background"] != settled or f["size"] != size]
    expect(not wrong, f"an early frame had {wrong[0] if wrong else ''}, not {settled} {size}")
    shelf = next((f["t"] for f in frames if f["shelf"]), None)
    return f"shelf {shelf} ms after navigation, dark from the first app frame"


HOVERED = "return document.querySelector('[data-lv-book]:hover')?.dataset.lvBook ?? null"


def tap_story(events, tapped):
    """How far a tap got, from what the page recorded after it."""
    kinds = [kind for when, kind, _ in events if when >= tapped]
    if "click" in kinds:
        return "clicked, but no book opened"
    if "touchstart" not in kinds:
        return "the touch never reached the page"
    if "touchcancel" in kinds:
        return "the touch was cancelled"
    return "touched, but WebKit sent no click"


def shelf_return(page, _):
    """A tap right after swiping back must reach the shelf."""
    rounds = []
    opened = f"location.hash && document.querySelector('{READER}')"
    for turn in range(1, 5):
        page.shelf()
        page.open(f"{library.LONG_BOOK}/02-chapter.md")
        native = page.js("return __gate.watch()")
        edge_back(page)
        page.wait("document.querySelector('[aria-label=\"Sort & Filter\"]')", 5)
        now = {"round": turn, "native": native, "hovered_before": page.js(HOVERED)}
        now["tapped"] = round(time.time() * 1000)
        page.tap("text:" + page.first_book)
        begun = time.monotonic()
        try:
            page.wait(opened, 4)
            now["opened_ms"] = round((time.monotonic() - begun) * 1000)
        except Missing:
            now["hovered_after"] = page.js(HOVERED)
        now["events"] = page.js("return __gate.events")
        if "opened_ms" not in now:
            now["story"] = tap_story(now["events"], now["tapped"])
            try:
                page.tap("text:" + page.first_book, 3)
                page.wait(opened, 4)
                now["second_tap"] = "opened the book"
            except Missing:
                now["second_tap"] = "was lost, too"
        rounds.append(now)
    page.save(f"shelf-return-{page.side}", rounds)
    lost = [r for r in rounds if "opened_ms" not in r]
    expect(
        not lost,
        "the first tap after swiping back was lost in "
        + "; ".join(
            f"round {r['round']} of 4 ({r['story']}; a second tap {r['second_tap']})"
            for r in lost
        ),
    )
    return f"book opened {[r['opened_ms'] for r in rounds]} ms after the tap"


def shelf_position(page, _):
    page.shelf()
    page.flick()
    time.sleep(1.5)
    before = page.shelf_top()
    expect(before > 100, "the shelf did not scroll")
    page.open(f"{library.LONG_BOOK}/02-chapter.md")
    edge_back(page)
    page.wait("document.querySelector('[aria-label=\"Sort & Filter\"]')", 5)
    time.sleep(1)
    after = page.shelf_top()
    expect(abs(after - before) < 24, f"the shelf went from {before} to {after}")
    return f"shelf stays at {after} px"


def cold_resume(page, backend):
    """Three sessions: every cold start opens where the last one ended.

    The server answers late, as over a mobile network. On loopback its rows
    arrive before the reader restores the position, which hides whether the
    device remembers it itself.
    """
    backend.forget_reader()
    backend.origin.progress_delay = PROGRESS_DELAY
    try:
        return resume_three_times(page)
    finally:
        backend.origin.progress_delay = 0


def resume_three_times(page):
    seen = []
    for share in (0.3, 0.6, 0.45):
        page.open(LONG)
        left = scroll_reader(page, share)
        page.device.terminate()
        page.launch()
        page.wait(
            f"(document.querySelector('{READER}')?.textContent || '').length > 400",
            15, "the chapter did not reopen",
        )  # fmt: skip
        time.sleep(3)
        now = page.reader_share()
        expect(abs(now - left) < 0.02, f"left at {left:.3f}, reopened at {now:.3f}")
        frames = [f for f in page.js("return __gate.boot") if f["reader"] and f["height"]]
        first = frames[0]["top"] / frames[0]["height"] if frames else now
        seen.append(f"{left:.2f}->{now:.2f} (first frame {first:.2f})")
    return ", ".join(seen)


def safe_areas(page, _):
    remarks = []
    for place in ("shelf", "reader"):
        page.shelf() if place == "shelf" else page.open(SPOKEN, "audio")
        time.sleep(0.6)
        found = page.js(
            """const probe = document.createElement('div');
            probe.style.cssText = 'position:fixed;visibility:hidden;' +
              'padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)';
            document.body.append(probe);
            const style = getComputedStyle(probe);
            const top = parseFloat(style.paddingTop), bottom = parseFloat(style.paddingBottom);
            probe.remove();
            const controls = [...document.querySelectorAll('button,input,[role=button]')]
              .map((e) => [e.getAttribute('aria-label') || e.textContent.trim().slice(0, 20),
                e.getBoundingClientRect(), e])
              .filter(([, r]) => r.width && r.bottom > 0 && r.top < innerHeight &&
                r.left >= 0 && r.right <= innerWidth)
              .filter(([, r, e]) => {
                const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                return hit && e.contains(hit);
              });
            return { top, bottom, height: innerHeight,
              high: controls.filter(([name, r]) => r.top < top - 1).map(([name]) => name),
              low: Math.max(0, ...controls.map(([, r]) => r.bottom)) };"""
        )
        expect(found["top"] > 0, "the page has no top inset: viewport-fit is lost")
        expect(not found["high"], f"{place}: {found['high']} under the status bar")
        remarks.append(
            f"{place}: insets {found['top']:.0f}/{found['bottom']:.0f}, "
            f"lowest control {found['height'] - found['low']:.0f} px from the edge"
        )
    return "; ".join(remarks)


KEYBOARD = """const view = visualViewport, field = document.activeElement;
const r = field?.getBoundingClientRect();
return { height: view.height, top: view.offsetTop, inner: innerHeight, scroll: scrollY,
  field: field?.tagName === 'INPUT' ? [r.top, r.bottom] : null };"""


def keyboard(page, _):
    page.shelf()
    # Not innerHeight at that time: in WKWebView it shrinks with the keyboard.
    full = page.js("return visualViewport.height")
    page.tap("label:Search all content")
    try:
        page.wait(f"visualViewport.height < {full - 150}", 8)
    except Missing:
        seen = page.js(KEYBOARD)
        raise Unclear(f"no software keyboard: {full} px before, now {seen}") from None
    time.sleep(0.8)
    view = page.js(KEYBOARD)
    page.save("keyboard", {"full": full, **view})
    expect(view["field"], "the search field lost the focus")
    top, bottom = view["field"]
    expect(
        top >= view["top"] - 1 and bottom <= view["top"] + view["height"] + 1,
        f"the field at {top:.0f}-{bottom:.0f} is not in the visible part: {view}",
    )
    page.device.type("memory")
    time.sleep(1)
    value = page.js("return document.activeElement?.value")
    expect(value == "memory", f"typing gave {value!r}")
    page.js("document.activeElement?.blur()")
    page.wait(f"visualViewport.height > {full - 20}", 6, "the page stays short")
    page.launch()
    return (
        f"the keyboard takes {full - view['height']:.0f} of {full:.0f} px, "
        f"the field ends {view['top'] + view['height'] - bottom:.0f} px above it"
    )


def status_bar(page, _):
    page.open(LONG)
    scroll_reader(page, 0.4)
    page.tap_at(page.width / 2, 12)
    try:
        page.wait(f"document.querySelector('{READER}').scrollTop < 5", 4)
    except Missing:
        raise Unclear("a synthetic tap on the status bar did not scroll") from None
    return "scrolls to the top"


def playback_sheet(page, _):
    page.open(SPOKEN, "audio")
    page.play()
    for turn in range(8):
        page.tap(PLAYBACK)
        time.sleep(0.8)
        expect(page.dialog(), f"the playback sheet did not open on tap {turn + 1}")
        page.dismiss()
    page.stop_playback()
    return "opened 8 of 8 times"


def background_audio(page, _):
    """Narration continues behind Home and enters the next chapter."""
    page.open(SPOKEN, "audio")
    page.play()
    time.sleep(1.5)
    page.device.home()
    time.sleep(3)
    first = page.device.audio()
    time.sleep(4)
    second = page.device.audio()
    expect(second.get("backgrounded"), "the app did not go to the background")
    moved = second["position"] - first["position"]
    expect(second["playing"] and 2.5 < moved < 6, f"moved {moved:.1f} s in 4 s")
    end = second["duration"]
    page.device.audio({"kind": "seek", "data": {"position": max(0.0, end - 3)}})
    begun, last = time.monotonic(), {}
    while time.monotonic() - begun < 20:
        last = page.device.audio()
        if last.get("index", 0) != second.get("index", 0) and last.get("playing"):
            break
        time.sleep(0.5)
    else:
        raise AssertionError(f"no next chapter in the background: {json.dumps(last)[:200]}")
    page.device.resume()
    time.sleep(2)
    playing = page.playing()
    page.stop_playback()
    expect(playing, "playback stopped when the app came back")
    return f"moved {moved:.1f} s in 4 s, then the next chapter started"


def wait_synced(page, backend, seconds=150):
    """Wait until the replica stops asking the server for content."""
    begun = time.monotonic()
    while time.monotonic() - begun < seconds:
        mark = time.time()
        time.sleep(4)
        recent = [
            target
            for when, _, target in backend.origin.requests
            if when > mark and ("/api/blob" in target or "/api/file" in target)
        ]
        if not recent and page.js("return (await navigator.storage.estimate()).usage") > 2e6:
            return time.monotonic() - begun
    raise Missing("the library did not finish synchronizing")


def offline(page, backend):
    page.launch()
    wait_synced(page, backend)
    page.open(SPOKEN, "audio")
    page.play()
    time.sleep(6)
    cached = page.device.audio_files() if hasattr(page.device, "audio_files") else {}
    page.stop_playback()
    backend.origin.stop()
    try:
        page.launch()
        page.shelf()
        cards = page.js(
            "return [...document.querySelectorAll('[data-lv-scroller=shelf] button,"
            "[data-lv-scroller=shelf] [role=button]')].length"
        )
        expect(cards > 5, "the shelf is empty without a server")
        for number in (1, 20, 60):
            page.open(f"book-{number:03d}/03-chapter.md")
        remark = "shelf and 3 books open"
        if cached:
            page.open(SPOKEN, "audio")
            page.play()
            time.sleep(1.5)
            page.stop_playback()
            remark += ", downloaded narration plays"
        else:
            remark += "; no narration had been downloaded"
    finally:
        backend.origin.start()
    page.launch()
    return remark


ALL = (
    first_paint,
    shelf_return,
    shelf_position,
    cold_resume,
    safe_areas,
    keyboard,
    status_bar,
    playback_sheet,
    background_audio,
    offline,
)


# -- the update suite --------------------------------------------------------

INVENTORY = """
const keep = {};
for (const key of Object.keys(localStorage).sort())
  if (/^lv-(theme|font|audio-rate|reading|lang|read-done|content|scale)|^lv:|^lv\\.offline/.test(key))
    keep[key] = localStorage.getItem(key);
const stores = {};
for (const { name } of await indexedDB.databases()) {
  const db = await new Promise((yes, no) => {
    const open = indexedDB.open(name);
    open.onsuccess = () => yes(open.result);
    open.onerror = () => no(open.error);
  });
  for (const store of [...db.objectStoreNames]) {
    const keys = await new Promise((yes, no) => {
      const all = db.transaction(store).objectStore(store).getAllKeys();
      all.onsuccess = () => yes(all.result);
      all.onerror = () => no(all.error);
    });
    stores[name + '/' + store] = keys.map(String).sort();
  }
  db.close();
}
return { keep, stores };
"""


def running_version(page):
    return page.js(
        "return [...document.scripts].map((s) => s.src).join(' ')"
        ".match(/index-[A-Za-z0-9._-]+?\\.js/)?.[0] ?? ''"
    )


def snapshot(page):
    found = page.js(INVENTORY)
    found["audio"] = page.device.audio_files()
    found["share"] = page.reader_share()
    found["background"] = page.js("return getComputedStyle(document.body).backgroundColor")
    return found


def intact(before, after, what, position=True):
    """Compare two snapshots; content may be added, but nothing may be lost.

    The old bundle does not restore the position itself after a cold start, so
    the position is only judged where the new bundle is the one that restores.
    """
    for key, value in before["keep"].items():
        if key == "lv-reading-positions":
            continue  # the position itself is compared below
        expect(after["keep"].get(key) == value, f"{what}: setting {key} changed")
    for store, keys in before["stores"].items():
        if not store.endswith(("/blobs", "/paths")):
            continue  # queues and counters are allowed to drain
        lost = set(keys) - set(after["stores"].get(store, []))
        expect(not lost, f"{what}: {store} lost {len(lost)} of {len(keys)} entries")
    for name, state in before["audio"].items():
        expect(after["audio"].get(name) == state, f"{what}: narration {name[:12]} changed")
    expect(after["background"] == before["background"], f"{what}: the theme changed")
    if not position:
        return
    moved = abs((after["share"] or 0) - (before["share"] or 0))
    expect(moved < 0.02, f"{what}: position {before['share']:.3f} -> {after['share']:.3f}")


class Update:
    """Old app, new bundle, back again: one story, told in order."""

    def __init__(self, page, backend, old, new, record):
        self.page = page
        self.backend = backend
        self.old = old
        self.new = new
        self.record = record  # record(name, function)

    def nudge(self):
        """What the app does when it returns to the foreground."""
        self.page.js("dispatchEvent(new Event('focus'))")

    def wait_version(self, bundle, seconds=60):
        begun = time.monotonic()
        while time.monotonic() - begun < seconds:
            try:
                if running_version(self.page) == bundle.version:
                    self.page.ready()
                    return time.monotonic() - begun
            except (RuntimeError, ValueError):
                pass  # the page is being replaced
            time.sleep(0.1)
        raise AssertionError(f"still not on {bundle.version} after {seconds} s")

    def prepare(self):
        page, origin = self.page, self.backend.origin
        self.backend.forget_reader()
        origin.bundle = self.old
        page.launch()
        expect(running_version(page) == self.old.version, "the app holds another bundle")
        wait_synced(page, self.backend)
        page.shelf()
        page.tap("label:Settings")
        time.sleep(1)
        page.tap("text:Dark")
        time.sleep(0.8)
        page.dismiss()
        page.open(SPOKEN, "audio")
        page.play()
        time.sleep(6)
        page.stop_playback()
        page.open(LONG)
        scroll_reader(page, 0.47)
        self.before = snapshot(page)
        blobs = sum(len(keys) for keys in self.before["stores"].values())
        expect(blobs > 100, "the replica holds no content to protect")
        return f"{blobs} stored entries, {len(self.before['audio'])} narration files"

    def interrupted(self):
        """The server goes away in the middle of the download."""
        page, origin = self.page, self.backend.origin
        origin.bundle = self.new
        origin.bundle_files = []
        origin.cut_after = 12
        self.nudge()
        begun = time.monotonic()
        while origin.listener and time.monotonic() - begun < 30:
            time.sleep(0.1)
        expect(not origin.listener, "the update never reached the cut")
        time.sleep(2)
        try:
            expect(running_version(page) == self.old.version, "a partial update went live")
            page.launch()
            expect(running_version(page) == self.old.version, "a partial update was booted")
            time.sleep(3)
            intact(self.before, snapshot(page), "after the cut", position=False)
        finally:
            origin.cut_after = None
            origin.start()
        return f"stays on the old bundle after {len(origin.bundle_files)} files"

    def switch(self, bundle, what):
        """Update to `bundle` while narration plays."""
        page, origin = self.page, self.backend.origin
        # Narrate another book: narration of this chapter would scroll it.
        page.stop_playback()
        page.open(SPOKEN, "audio")
        page.play()
        page.open(LONG)
        scroll_reader(page, 0.47)
        expect(page.playing(), f"{what}: playback stopped while turning to a chapter")
        before = snapshot(page)
        origin.requests = []
        start = page.device.audio()
        begun = time.monotonic()
        origin.bundle = bundle
        self.nudge()
        spent = self.wait_version(bundle)
        end = page.device.audio()
        elapsed = time.monotonic() - begun
        time.sleep(4)
        after = snapshot(page)
        intact(before, after, what, position=bundle is self.new)
        moved = end["position"] - start["position"]
        rate = start.get("rate") or 1
        expect(end["playing"], f"{what}: playback stopped")
        expect(
            abs(moved - elapsed * rate) < 1.5,
            f"{what}: audio moved {moved:.1f} s in {elapsed:.1f} s",
        )
        again = [t for _, _, t in origin.requests if "/api/blob" in t]
        expect(len(again) < 10, f"{what}: {len(again)} blobs were downloaded again")
        return (
            f"switched in {spent:.1f} s, audio went on, nothing lost, position "
            f"{before['share']:.3f} -> {after['share']:.3f}"
        )

    def run(self):
        self.record("prepare the old app", self.prepare)
        self.record("interrupted download", self.interrupted)
        self.record("update to the new bundle", lambda: self.switch(self.new, "update"))
        self.record("back to the old bundle", lambda: self.switch(self.old, "rollback"))
        self.record("update again", lambda: self.switch(self.new, "second update"))
        self.record("cold start after the update", self.cold)

    def cold(self):
        page = self.page
        page.stop_playback()
        time.sleep(2)
        before = snapshot(page)
        page.launch()
        time.sleep(4)
        expect(running_version(page) == self.new.version, "the update did not survive")
        intact(before, snapshot(page), "cold start")
        return "new bundle, same settings, position and downloads"

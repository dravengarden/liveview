"""What has to work, apart from how smoothly it moves.

Each function check gets a page and returns a short remark, raises
AssertionError when the reader is wrong, or raises Unclear when the Simulator
cannot decide.
"""
import hashlib
import json
import statistics
import time
import urllib.error

import library
import start
from device import Blocked, NotUp
from page import PLAYBACK, READER, Missing

LONG = f"{library.LONG_BOOK}/01-chapter.md"
SPOKEN = f"{library.AUDIO_BOOKS[0]}/01-chapter.spoken.md"


PROGRESS_DELAY = 1.5  # seconds
SWIPE = 0.22  # seconds
# From lifting to the next touch. A touch of its own comes 210 to 240 ms after the
# swipe at the earliest: iOS takes that long to finish the synthetic swipe.
DELAYS = (0.25, 0.3, 0.4)
TAPS = 7  # per delay
LATENCY = -410  # ms from the time between two strokes to that between their touches
EXPECTED = 200  # ms after the swipe a tap has to work if the page never says ready
TOLERANCE = 40  # ms between the wanted and the measured delay of a tap
STARTS = 10  # cold starts of each version that count
START_SLOWER = 300  # ms the median start may take longer than the old one
SLOW_START = 1000  # ms over the old median from which a single start is named
AUDIO_QUIET = 5  # seconds without a new narration file before nothing is on its way
KEYBOARDS = 20  # taps on the search field
PAUSES = (0.3, 1.0)  # seconds, in turn, from the closed keyboard to the next tap
NEVER = "the tap never arrived"
CROSSING = 30  # ms for `ready` to get from the page to the shell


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
    page.drag(3, page.height * 0.5, page.width * 0.75, page.height * 0.5, SWIPE)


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
        record = page.js(start.BOOT)
        now = page.js("return getComputedStyle(document.body).backgroundColor")
    finally:
        page.shelf()
        page.tap("label:Settings")
        time.sleep(1)
        page.tap("text:Auto")
        time.sleep(0.6)
        page.dismiss()
    expect(now == settled, f"background {settled} became {now} after a cold start")
    page.save(f"first-paint-{page.side}", record)
    recorded = record["frames"]
    frames = [f for f in recorded if f["app"]]
    expect(frames, "no frame of the app was recorded")
    seen = [i for i, f in enumerate(recorded) if f["splash"]]
    bare = [f for f in recorded[seen[0] if seen else 0 :] if not f["splash"] and not f["app"]]
    expect(not bare, f"a frame had neither the splash nor the reader: {bare[:1]}")
    wrong = [f for f in frames if f["background"] != settled or f["size"] != size]
    expect(not wrong, f"an early frame had {wrong[0] if wrong else ''}, not {settled} {size}")
    return (
        f"shelf {start.shelf_at(record)} ms after navigation, dark from the first app "
        f"frame; {start.slowest(record)}"
    )


def cold_start(page, _):
    """Time to the shelf, old and new in turn, so that no burst meets only one of them."""
    page.shelf()
    seen = {"old": [], "new": []}
    try:
        # The very first start of a version after other checks may load its files anew.
        for turn in range(STARTS + 1):
            for side in seen:
                page.swap(side)
                record = {"counted": turn > 0}
                seen[side].append(record)
                asked, mac = time.time(), page.follow_mac()
                page.launch()
                try:
                    page.wait("__gate.boot.some((f) => f.app && f.shelf)", 15, "the shelf")
                    time.sleep(0.5)
                finally:
                    record.update(page.js(start.BOOT), asked=round(asked * 1000), mac=mac())
    finally:
        page.save("cold-start", seen)
        page.swap("new")
        page.launch()
    return cold_story(seen)


def cold_story(seen):
    """Judge the medians; name every slow start with what the Mac did meanwhile."""
    times = {
        side: sorted(start.shelf_at(r) for r in records if r["counted"])
        for side, records in seen.items()
    }
    old, new = (statistics.median(times[side]) for side in ("old", "new"))
    limit, late = old + START_SLOWER, old + SLOW_START
    counts = ", ".join(
        f"{side} {sum(t > late for t in times[side])} of {len(times[side])}"
        for side in ("new", "old")
    )
    said = [
        f"shelf after {new:.0f} ms new, {old:.0f} ms old (medians); limit {limit:.0f} ms",
        f"slow starts, over {late:.0f} ms: {counts}",
        f"new {times['new']}", f"old {times['old']}",
    ]  # fmt: skip
    every = [(side, r) for side, records in seen.items() for r in records]
    slow = sorted(
        ((side, r) for side, r in every if start.shelf_at(r) > late), key=lambda one: one[1]["at"]
    )
    for side, r in slow:
        said.append(
            f"{side} {start.shelf_at(r)} ms at "
            f"{time.strftime('%H:%M:%S', time.localtime(r['at'] / 1000))}"
            f"{'' if r['counted'] else ' (not counted)'}: {start.slowest(r)}; "
            f"{r['at'] - r['asked']} ms from asking for the app to its page; {spent(r['mac'])}"
        )
    usual = [r["mac"]["idle"] for _, r in every if start.shelf_at(r) <= late]
    usual = [idle for idle in usual if idle is not None]
    if slow and usual:
        said.append(f"during the other starts the Mac was {statistics.median(usual):.0f} % idle")
    remark = "; ".join(said)
    expect(new <= limit, f"the new version starts too slowly: {remark}")
    return remark


def spent(mac):
    """What the Mac did during a start, in words."""
    busy = ", ".join(f"{name} {seconds} s" for name, seconds in mac["busiest"][:4])
    idle = "unknown" if mac["idle"] is None else f"{mac['idle']:.0f} %"
    return (
        f"the Mac in these {mac['seconds']} s: {idle} idle, load {mac['load']}, "
        f"clock {mac['late_s']} s late, disk {mac['disk_mb']} MB, CPU time: {busy or 'unknown'}"
    )


HOVERED = "return document.querySelector('[data-lv-book]:hover')?.dataset.lvBook ?? null"


def tap_story(events, tapped):
    """How far a tap got, from what the page recorded after it."""
    kinds = [kind for when, kind, *_ in events if when >= tapped]
    if "click" in kinds:
        return "clicked, but no book opened"
    if "touchstart" not in kinds:
        if any(e[1:3] == ["native", "ready"] and e[0] >= tapped for e in events):
            return "tapped before the page was ready; the touch never reached it"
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


def tap_window(page, _):
    """How soon after swiping back the shelf takes a tap.

    Each round is judged by when the finger really came down, not by the delay
    that was asked for; a round that missed its delay does not count. Taps that come
    sooner than the first delay stay untested. The book is opened by a touch: only
    then does the shell hold a picture of the shelf.
    """
    page.shelf()
    slug = page.js(
        """return [...document.querySelectorAll('[data-lv-book]')].find((e) => {
          const r = e.getBoundingClientRect();
          return r.width && r.top > 80 && r.bottom < innerHeight - 100 &&
            !%s.includes(e.dataset.lvBook);
        })?.dataset.lvBook ?? null"""
        % json.dumps([library.LONG_BOOK, *library.AUDIO_BOOKS])
    )
    expect(slug, "no short book is visible on the shelf")
    card = f'[data-lv-book="{slug}"]'
    opened = (
        f"location.hash && (document.querySelector('{READER}')?.textContent || '').length > 200"
    )
    rounds = []
    # Once without a swipe: opening a book for the first time may reorder the shelf.
    page.tap(card)
    page.wait(opened, 10, f"{slug} did not open")
    for turn in range(TAPS):
        for delay in DELAYS:
            page.shelf()
            box = page.box(card)
            expect(box, f"{slug} left the visible part of the shelf")
            x, y = box["x"] + box["w"] / 2, box["y"] + box["h"] / 2
            if page.js("return __gate.watch()") != "watched":
                raise Unclear("the messages to the native shell cannot be watched")
            ((sent, _),) = page.device.gesture([(0, x, y), (0.05, x, y)])
            page.wait(opened, 10, f"{slug} did not open")
            time.sleep(1.2)
            lag = touch_lag(page.js("return __gate.events"), sent)
            page.js("return __gate.watch()")
            middle = page.height * 0.5
            begin = max(SWIPE, delay - latency(rounds) / 1000)
            swipe, tap = page.device.gesture(
                page.stroke(3, middle, page.width * 0.75, middle, SWIPE),
                [(begin, x, y), (begin + 0.05, x, y)],
            )
            time.sleep(2.2)
            now = tap_result(page.js("return __gate.events"), tap[0], lag)
            now.update(delay_ms=round(delay * 1000), turn=turn + 1, lag_ms=lag)
            now.update(swipe=swipe, tap=tap, begin_ms=round(begin * 1000))
            now["opened"] = bool(page.js(f"return !!({opened})")) and now["popped"]
            rounds.append(now)
    page.save(f"tap-window-{page.side}", rounds)
    return tap_verdict(rounds)


def latency(rounds):
    """What this device adds to the time between two strokes, from earlier rounds.

    It is measured from when the strokes were sent, so it also holds for a round in
    which the tap had to wait for the swipe.
    """
    known = sorted(
        r["touch_ms"] - (r["tap"][0] - r["swipe"][0])
        for r in rounds
        if r["popped"] and r["touch_ms"] is not None
    )
    return known[len(known) // 2] if known else LATENCY


def touch_lag(events, sent):
    """Milliseconds from sending a tap to the finger on the glass, or None."""
    return next(
        (stamp[0] - sent for _, kind, _, *stamp in events if kind == "touchstart" and stamp),
        None,
    )


def tap_result(events, sent, lag):
    """What the page saw of a swipe and the tap after it.

    Times count from the moment the swiping finger left the glass. A tap that the
    page never saw is placed by when it was sent.
    """
    pop = next((i for i, e in enumerate(events) if e[1:3] == ["native", "pop"]), None)
    now = {"popped": pop is not None, "events": events, "touch_ms": None, "ready_ms": None}
    if pop is None:
        return now
    ends = [e[3] for e in events[: pop + 1] if e[1] == "touchend" and len(e) > 3]
    lift = ends[-1] if ends else events[pop][0]
    later = events[pop + 1 :]
    now["ready_ms"] = next((e[0] - lift for e in later if e[1:3] == ["native", "ready"]), None)
    seen = next((e for e in later if e[1] == "touchstart"), None)
    now["seen"] = seen is not None
    now["clicked"] = any(e[1] == "click" for e in later)
    if seen:
        now["touch_ms"] = (seen[3] if len(seen) > 3 else seen[0]) - lift
    elif lag is not None:
        now["touch_ms"] = sent + lag - lift
    return now


def tap_verdict(rounds):
    timed = [r for r in rounds if r["popped"] and r["touch_ms"] is not None]
    good = [r for r in timed if abs(r["touch_ms"] - r["delay_ms"]) <= TOLERANCE]
    if len(good) * 2 < len(rounds):
        pairs = ", ".join(f"{r['delay_ms']}->{r['touch_ms']}" for r in timed[:8])
        raise Unclear(
            f"only {len(good)} of {len(rounds)} taps came at the right time "
            f"(ms asked->measured: {pairs or 'none'})"
        )
    counts = []
    for delay in sorted({r["delay_ms"] for r in rounds}):
        same = [r for r in good if r["delay_ms"] == delay]
        lost = sum(1 for r in same if not r["opened"])
        counts.append(f"{delay} ms: {lost}/{len(same)}" if same else f"{delay} ms: not reached")
    lost = [r for r in good if not r["opened"]]
    # The shell holds touches until the page is ready, and hears of that a moment
    # later. Without any `ready` a person decides: the shelf has been there a while.
    late = [
        r for r in lost
        if r["touch_ms"] >= (EXPECTED if r["ready_ms"] is None else r["ready_ms"] + CROSSING)
    ]  # fmt: skip
    ready = sorted(r["ready_ms"] for r in good if r["ready_ms"] is not None)
    remark = (
        f"lost {len(lost)} of {len(good)} taps, {len(late)} of them after the shelf was "
        f"ready; by delay after the swipe: {', '.join(counts)}; "
        f"{sum(1 for r in lost if r['seen'])} lost ones reached the page; "
        + (f"ready after {ready[0]}-{ready[-1]} ms" if ready else "never ready")
        + f"; {len(rounds) - len(good)} rounds off time and not counted"
    )
    expect(not late, remark)
    return remark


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


# What the reader shows in every frame, by the start of its text. Not all of the text is
# read: an audiobook page and a long chapter are both told apart by their first words.
TITLES = """
const seen = globalThis.__gateTitles = [];
const begun = performance.now();
const look = () => {
  if (globalThis.__gateTitles !== seen) return;
  const reader = document.querySelector('%s');
  const first = reader && document.createTreeWalker(reader, NodeFilter.SHOW_TEXT,
    (node) => node.data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP).nextNode();
  const title = first ? first.data.trim().slice(0, 60) : null;
  if (!seen.length || seen.at(-1)[1] !== title)
    seen.push([Math.round(performance.now() - begun), title]);
  requestAnimationFrame(look);
};
look();
return seen[0];
""" % READER


def wrong_chapters(seen, left, wanted):
    """[(title, ms)] of what was neither the page being left nor the one asked for."""
    ends = [at for at, _ in seen[1:]] + [seen[-1][0]]
    return [
        (title, end - at) for (at, title), end in zip(seen, ends)
        if title and title not in (left, wanted)
    ]  # fmt: skip


def chapter_switch(page, backend):
    """From a narrated chapter to a text chapter, after another one was read.

    No frame may show the text of the chapter read before. Once by the address, as
    Back and Forward do, and once by the button that changes from listening to
    reading. The first way must also restore the position in the chapter.
    """
    other = f"{library.LONG_BOOK[:-1]}5/02-chapter.md"
    rounds, share = [], None

    def leave(how, wanted, act):
        page.open(other)
        page.open(SPOKEN, "audio")
        left = page.js(TITLES)[1]
        # Slow answers for reading positions, as over a mobile network.
        backend.origin.progress_delay = PROGRESS_DELAY
        try:
            act()
            page.wait(f"__gateTitles.at(-1)[1] === {json.dumps(wanted)}", 15, f"{wanted!r} {how}")
            time.sleep(1.2)
        finally:
            backend.origin.progress_delay = 0
            seen = page.js("const seen = __gateTitles; __gateTitles = null; return seen")
            wrong = wrong_chapters(seen, left, wanted)
            rounds.append({"how": how, "left": left, "wanted": wanted, "seen": seen, "wrong": wrong})
            page.save(f"chapter-switch-{page.side}", rounds)

    page.open(LONG)
    before = scroll_reader(page, 0.47)
    address = json.dumps("#" + LONG.replace("/", "%2F"))
    leave("by the address", "A long chapter", lambda: page.js(f"location.hash = {address}"))
    share = page.reader_share()
    book = library.AUDIO_BOOKS[0]
    leave("by the button", f"Chapter 1 of {book}", lambda: page.tap("label:Read (text)"))
    wrong = [
        f"{title!r} for {ms} ms {r['how']}" for r in rounds for title, ms in r["wrong"]
    ]  # fmt: skip
    expect(not wrong, f"the text of another chapter was shown: {'; '.join(wrong)}")
    expect(abs((share or 0) - before) < 0.02, f"position {before:.3f} -> {share}")
    shown = [r["seen"][-1][0] for r in rounds]
    return f"right chapter {shown[0]} ms after the address, {shown[1]} ms after the tap; position kept"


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


# Everything that can take the focus: a finger, a change of the page or of its
# size, the reader's own blur(), or WebKit without any of them.
FOCUS = """
if (globalThis.__gateFocus) return true;
const watch = globalThis.__gateFocus = { events: [], field: null };
const sizes = () => {
  const view = visualViewport;
  return [innerHeight, view.height, view.offsetTop, scrollY].map(Math.round).join('/');
};
const name = (node) => node instanceof Element
  ? `${node.tagName.toLowerCase()} ${node.getAttribute('aria-label') || ''}`.trim() : 'page';
const note = (...entry) => {
  if (watch.events.length < 400) watch.events.push([Date.now(), ...entry]);
};
for (const kind of ['touchstart', 'touchend', 'touchcancel', 'pointerdown', 'click',
  'focusin', 'focusout', 'hashchange', 'visibilitychange'])
  addEventListener(kind, (event) => note(kind, name(event.target), sizes()),
    { capture: true, passive: true });
for (const kind of ['resize', 'scroll'])
  visualViewport.addEventListener(kind, () => note(`visual ${kind}`, sizes()));
addEventListener('resize', () => note('layout resize', sizes()));
let before = sizes();
const frame = () => {
  const now = sizes();
  if (now !== before) note('sizes', now);
  before = now;
  requestAnimationFrame(frame);
};
requestAnimationFrame(frame);
watch.blur = HTMLElement.prototype.blur;
HTMLElement.prototype.blur = function () {
  note('blur()', `${name(this)} at ${sizes()}; ${(new Error().stack || '').split('\\n').slice(1, 4)
    .map((line) => line.replace(/\\S*\\//g, '').slice(0, 60)).join(' < ')}`);
  return watch.blur.call(this);
};
new MutationObserver((records) => {
  if (watch.field && !watch.field.isConnected) {
    note('removed', 'the search field');
    watch.field = null;
  }
  note('changed', `${records.length} records, ${name(records[0].target)}`);
}).observe(document, { subtree: true, childList: true });
return true;
"""


def focus_story(events):
    """What took the focus away, from what the page recorded after a tap."""
    kinds = [kind for _, kind, *_ in events]
    if "focusin" not in kinds:
        return "never focused" if "touchstart" in kinds else NEVER
    first = kinds.index("focusin")
    if "focusout" not in kinds[first:]:
        return "removed from the page" if "removed" in kinds[first:] else None
    lost = kinds.index("focusout", first)
    # Layout height/visual height/its offset/scroll position, as they changed.
    sizes = [e[-1] for e in events[: lost + 1]
             if e[1] in ("focusin", "sizes", "visual resize", "layout resize", "focusout")]  # fmt: skip
    changes = [now for now, was in zip(sizes, [None, *sizes]) if now != was][-4:]
    after = f"after {events[lost][0] - events[first][0]} ms at {' > '.join(changes)}"
    # blur() runs its event handlers before it returns, so it is the last before it.
    if "blur()" in kinds[first:lost]:
        return f"the reader called blur() {after}"
    if "removed" in kinds[first : lost + 2]:
        return f"removed from the page {after}"
    touched = [k for k in kinds[first:lost] if k in ("touchstart", "pointerdown")]
    return f"{'another touch' if touched else 'WebKit or iOS took the focus'} {after}"


def keyboard(page, _):
    """The search opens the keyboard, keeps the focus and stays visible, every time.

    A tap right after the keyboard has closed may never reach the page, with the old
    bundle too. Such a tap is reported; everything else that goes wrong fails.
    """
    page.shelf()
    page.js(FOCUS)
    # Not innerHeight at that time: in WKWebView it shrinks with the keyboard.
    full = page.js("return visualViewport.height")
    rounds = []
    for turn in range(KEYBOARDS):
        pause = PAUSES[turn % len(PAUSES)]
        if turn:
            page.js("__gateFocus.blur.call(document.activeElement)")
            page.wait(f"visualViewport.height > {full - 20}", 6, "the page stays short")
            time.sleep(pause)
        page.js(
            "__gateFocus.events = [];"
            "__gateFocus.field = document.querySelector('input[aria-label=\"Search all content\"]')"
        )
        tapped = page.tap("label:Search all content")
        try:
            page.wait(f"visualViewport.height < {full - 150}", 8)
            shown = True
        except Missing:
            shown = False
        time.sleep(0.8)
        view, events = page.js(KEYBOARD), page.js("return __gateFocus.events")
        story = focus_story(events)
        if not view["field"]:
            story = story or "the focus is gone without an event"
        early = story == NEVER and turn > 0 and pause == PAUSES[0]
        if story and turn:
            story = f"{story} ({pause} s after the keyboard had closed)"
        rounds.append(
            {"shown": shown, "view": view, "lost": story, "events": events,
             "pause": pause if turn else None, "tapped": tapped, "early": early}
        )  # fmt: skip
        page.save(f"keyboard-{page.side}", {"full": full, "rounds": rounds})
        if not shown and not story:
            raise Unclear(f"no software keyboard: {full} px before, now {view}")
    lost = [now["lost"] for now in rounds if now["lost"] and not now["early"]]
    early = sum(now["early"] for now in rounds)
    soon = sum(now["pause"] == PAUSES[0] for now in rounds)
    held = f"{early} of {soon} taps {PAUSES[0]} s after the keyboard had closed never arrived"
    expect(
        not lost,
        f"the search did not open or closed again after {len(lost)} of {len(rounds)} taps: "
        + "; ".join(sorted(set(lost))) + f"; not counted: {held}",
    )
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
        f"kept the focus after {len(rounds) - early} of {len(rounds)} taps; {held}; "
        f"the keyboard takes {full - view['height']:.0f} of {full:.0f} px, "
        f"the field ends {view['top'] + view['height'] - bottom:.0f} px above it"
    )


# What the page learns of a tap on the status bar: from the native shell, or as a touch.
STATUS_TAPS = """
globalThis.__gateTaps?.stop.abort();
const taps = globalThis.__gateTaps = { native: 0, touch: 0, stop: new AbortController() };
const options = { capture: true, signal: taps.stop.signal };
addEventListener('lv-status-bar-tap', () => { taps.native++; }, options);
addEventListener('pointerdown', () => { taps.touch++; }, options);
return true;
"""


STATUS_TRIES = 3


def tap_status_bar(page):
    """Tap beside what else is up there: the middle of an iPad has its window controls."""
    page.js(STATUS_TAPS)
    page.tap_at(page.width * (0.5 if page.width < 600 else 0.3), 10)


def at_rest(where, seconds=8):
    """The position after a flick has run out, which takes longer on a busy Mac."""
    begun, last = time.monotonic(), where()
    while time.monotonic() - begun < seconds:
        time.sleep(0.5)
        now = where()
        if now == last:
            return now
        last = now
    raise AssertionError(f"still moving after {seconds} s, at {last} px")


def expect_top(page, place, where):
    """`where` tells how far the page is from its top. Returns how many taps iOS kept.

    On a busy Mac a tap lasts long enough for iPadOS to show its own menu bar, which
    takes the tap. A tap that reached neither the shell nor the page says nothing
    about the app, so it is sent again once the menu bar is gone. A shell that never
    hears of a tap still fails: it misses every one.
    """
    before = where()
    expect(before and before > 100, f"{place} did not scroll down: {before}")
    for kept in range(STATUS_TRIES):
        tap_status_bar(page)
        begun = time.monotonic()
        while time.monotonic() - begun < 4:
            if where() < 5:
                time.sleep(1.5)
                expect(where() < 5, f"{place} went back to {where()} px")
                return kept
            time.sleep(0.1)
        heard = page.js("const { native, touch } = globalThis.__gateTaps; return { native, touch }")
        if heard["native"] or heard["touch"]:
            break
        time.sleep(5)
    reason = "the page heard of it and stayed" if heard["native"] else "iOS did not ask the shell"
    raise AssertionError(
        f"a tap on the status bar left {place} at {where()} of {before} px "
        f"after {kept + 1} taps: {reason}; {heard}"
    )


def status_bar(page, _):
    """A tap on the status bar takes the page in front to its top. iOS never hands
    the tap to the page, so this needs the native shell."""
    page.open(LONG)
    scroll_reader(page, 0.4)
    kept = expect_top(page, "the chapter", page.reader_top)
    page.open(f"{library.LONG_BOOK}/02-chapter.md")
    page.open(LONG)
    time.sleep(1)
    expect(page.reader_top() < 5, f"the chapter opened again at {page.reader_top()} px")

    page.shelf()
    page.flick()
    time.sleep(1.5)
    kept += expect_top(page, "the shelf", page.shelf_top)

    page.flick()
    time.sleep(1.5)
    before = at_rest(page.shelf_top)
    page.tap("label:Settings")
    time.sleep(1)
    expect(page.dialog(), "the settings did not open")
    tap_status_bar(page)
    time.sleep(1.5)
    after = page.shelf_top()
    page.dismiss()
    expect(before > 100, f"the shelf did not scroll down again: {before}")
    expect(abs(after - before) < 5, f"behind the settings the shelf went from {before} to {after}")
    story = "chapter and shelf go to the top and stay; behind a sheet nothing moves"
    return story + (f"; iOS kept {kept} taps for its menu bar" if kept else "")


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
    """Exercise both named audiobook voices and unnamed read-aloud audio."""
    page.open(SPOKEN, "audio")
    page.play()
    audiobook = background_transitions(page)
    page.open(f"{library.AUDIO_BOOKS[1]}/01-chapter.md")
    page.tap("label:Read this page aloud")
    deadline = time.monotonic() + 20
    while not page.playing():
        if time.monotonic() > deadline:
            raise Missing("read-aloud did not start")
        time.sleep(0.15)
    aloud = background_transitions(page)
    return f"audiobook {audiobook}, read-aloud {aloud}"


def background_transitions(page):
    """Narration crosses two chapter ends behind Home on one native queue."""
    time.sleep(1.5)
    page.device.home()
    time.sleep(3)
    first = page.device.audio()
    time.sleep(4)
    second = page.device.audio()
    expect(second.get("backgrounded"), "the app did not go to the background")
    moved = second["position"] - first["position"]
    expect(second["playing"] and 2.5 < moved < 6, f"moved {moved:.1f} s in 4 s")
    # Only the native debug bridge runs here. No page commands or queue
    # refills between ends. A foreground fallback would replace the queue.
    last = second
    expect(second.get("queueId"), "no native playback queue")
    for offset in (1, 2):
        previous = last["context"]
        end = last["duration"]
        expect(end > 3, "missing chapter duration")
        page.device.audio({"kind": "seek", "data": {"position": end - 3}})
        begun = time.monotonic()
        while time.monotonic() - begun < 20:
            last = page.device.audio()
            expect(last.get("backgrounded"), "app came to the foreground")
            expect(last.get("queueId") == second["queueId"], "native queue replaced")
            if (last["index"] == second["index"] + offset and last["playing"]
                    and last["duration"] > 3 and last["position"] > 0):
                break
            time.sleep(0.5)
        else:
            raise AssertionError(f"background transition {offset} failed: {json.dumps(last)[:200]}")
        expect(last["completed"][-1]["context"] == previous,
               "missing completion for the previous chapter")
    page.device.resume()
    time.sleep(2)
    playing = page.playing()
    page.stop_playback()
    expect(playing, "playback stopped when the app came back")
    return f"moved {moved:.1f} s in 4 s, then two chapters started"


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
    """The shelf and downloaded books, without a server and without sound."""
    page.launch()
    wait_synced(page, backend)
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
    finally:
        backend.origin.start()
    page.launch()
    return "shelf and 3 books open"


def offline_audio(page, backend):
    """Downloaded narration plays without a server."""
    page.launch()
    wait_synced(page, backend)
    page.open(SPOKEN, "audio")
    page.play()
    time.sleep(6)
    cached = page.device.audio_files()
    page.stop_playback()
    if not cached:
        raise Unclear("no narration had been downloaded after 6 s of playback")
    backend.origin.stop()
    try:
        page.launch()
        page.open(SPOKEN, "audio")
        page.play()
        time.sleep(1.5)
        page.stop_playback()
    finally:
        backend.origin.start()
    page.launch()
    return f"plays from {len(cached)} downloaded files"


ALL = (
    first_paint,
    cold_start,
    shelf_return,
    tap_window,
    shelf_position,
    cold_resume,
    chapter_switch,
    safe_areas,
    keyboard,
    status_bar,
    playback_sheet,
    background_audio,
    offline,
    offline_audio,
)
SOUND = (playback_sheet, background_audio, offline_audio)  # need the Mac's audio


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


def whole(files, backend, known):
    """What is not finished among the narration files, in words, or None."""
    for name, state in sorted(files.items()):
        if name.endswith(".part"):
            return f"{name[:12]} is still being written"
        key = name.split(".")[0]
        if key not in known:
            try:
                blob = backend.get(f"/api/blob/{key}")
                known[key] = [len(blob), hashlib.sha256(blob).hexdigest()]
            except urllib.error.HTTPError:
                known[key] = None  # the server has no such file to compare with
        if known[key] and known[key] != [state["size"], state["sha256"]]:
            same = known[key][0] == state["size"]
            return f"{key[:12]} {'differs from' if same else 'is not as long as'} the server's: " + (
                "same size, other content" if same else f"{state['size']} of {known[key][0]} bytes"
            )
    return None


def settled_audio(page, backend, seconds=60):
    """The narration files, once all are the server's and none has come for a while.

    A download that still runs would look like a change of what was there before.
    """
    known, before, since = {}, None, time.monotonic()
    deadline = since + seconds
    while True:
        files = page.device.audio_files()
        state = {name: [f["size"], f["sha256"]] for name, f in files.items()}
        if state != before:
            before, since = state, time.monotonic()
        problem = whole(files, backend, known)
        if not problem and time.monotonic() - since >= AUDIO_QUIET:
            return files
        if time.monotonic() > deadline:
            raise AssertionError(
                f"the narration files are not complete after {seconds} s: "
                f"{problem or f'{len(files)} files, and more keep coming'}"
            )
        time.sleep(0.5)


def changed_audio(before, after):
    """What happened to a narration file, in words, or None. Its time is no loss."""
    if after is None:
        return f"is missing ({before['size']} bytes before)"
    if after["size"] != before["size"]:
        return f"changed its size: {before['size']} -> {after['size']} bytes"
    if after["sha256"] != before["sha256"]:
        return f"changed its content ({before['size']} bytes as before)"
    return None


def snapshot(page, audio=None):
    found = page.js(INVENTORY)
    found["audio"] = page.device.audio_files() if audio is None else audio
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
        change = changed_audio(state, after["audio"].get(name))
        expect(not change, f"{what}: narration {name[:12]} {change}")
    expect(after["background"] == before["background"], f"{what}: the theme changed")
    if not position:
        return
    moved = abs((after["share"] or 0) - (before["share"] or 0))
    expect(moved < 0.02, f"{what}: position {before['share']:.3f} -> {after['share']:.3f}")


class Update:
    """Old app, new bundle, back again: one story, told in order."""

    def __init__(self, page, backend, old, new, record, silent=None):
        self.page = page
        self.backend = backend
        self.old = old
        self.new = new
        self.record = record  # record(name, function)
        self.silent = silent  # why this Mac cannot play, if it cannot
        self.switches = []  # what ran before and after each switch
        self.audio = []  # the narration files around each part

    def stable(self):
        """What must survive, taken when no download can change it any more."""
        return snapshot(self.page, settled_audio(self.page, self.backend))

    def compare(self, before, what, **options):
        after = snapshot(self.page)
        self.audio.append({"part": what, "before": before["audio"], "after": after["audio"]})
        self.page.save("narration", self.audio)
        intact(before, after, what, **options)
        return after

    def nudge(self):
        """What the app does when it returns to the foreground."""
        self.page.js("dispatchEvent(new Event('focus'))")

    def wait_version(self, bundle, name, seconds=60):
        """Wait until the reader of `bundle` runs; say what is missing if it does not."""
        page = self.page
        begun = time.monotonic()

        def failed(what):
            found = start.examine(page, self.backend.origin, bundle.version, name)
            return AssertionError(f"{what}: {found}")

        while True:
            try:
                if running_version(page) == bundle.version:
                    break
            except (Blocked, NotUp):
                raise
            except (RuntimeError, ValueError):
                pass  # the page is being replaced
            if time.monotonic() - begun > seconds:
                raise failed(f"still not on {bundle.version} after {seconds} s")
            time.sleep(0.1)
        arrived = time.monotonic() - begun
        try:
            page.ready()
        except Missing:
            spent = time.monotonic() - begun - arrived
            raise failed(
                f"{bundle.version} was loaded after {arrived:.1f} s, but the reader did "
                f"not start in {spent:.0f} s"
            ) from None
        spent = time.monotonic() - begun
        if "without-replica" in [stage for stage, _ in page.js(start.STAGES)]:
            raise failed(f"{bundle.version} started without its library")
        return spent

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
        # Opening it is enough to download it, so a silent Mac has files to lose, too.
        page.open(SPOKEN, "audio")
        if not self.silent:
            try:
                page.play()
                time.sleep(6)
                page.stop_playback()
            except Blocked as problem:
                if not problem.host:
                    raise
                self.silent = problem.host
                page.launch()
        page.open(LONG)
        scroll_reader(page, 0.47)
        self.before = self.stable()
        expect(self.before["audio"], "opening a spoken chapter downloaded no narration")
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
            self.compare(self.before, "after the cut", position=False)
        finally:
            origin.cut_after = None
            # The app looks for updates as soon as it reaches the server again. It must
            # not find the new bundle before `switch` watches.
            origin.bundle = self.old
            origin.start()
        return f"stays on the old bundle after {len(origin.bundle_files)} files"

    def switch(self, begin, bundle, what):
        """From `begin` to `bundle` while narration plays, if this Mac can play."""
        page, origin = self.page, self.backend.origin
        sound = not self.silent
        if sound:
            # Narrate another book: narration of this chapter would scroll it.
            page.stop_playback()
            page.open(SPOKEN, "audio")
            page.play()
        page.open(LONG)
        scroll_reader(page, 0.47)
        if sound:
            expect(page.playing(), f"{what}: playback stopped while turning to a chapter")
        before = self.stable()
        origin.requests, origin.bundle_files = [], []
        first = page.device.audio() if sound else {}
        seen = {"part": what, "at": time.strftime("%H:%M:%S"), "before": running_version(page)}
        self.switches.append(seen)
        self.page.save("switches", self.switches)
        expect(
            seen["before"] == begin.version,
            f"{what}: {seen['before']} ran before the switch, not {begin.version}",
        )
        begun = time.monotonic()
        origin.bundle = bundle
        self.nudge()
        spent = self.wait_version(bundle, what.replace(" ", "-"))
        seen.update(after=running_version(page), seconds=round(spent, 2))
        self.page.save("switches", self.switches)
        end = page.device.audio() if sound else {}
        elapsed = time.monotonic() - begun
        time.sleep(4)
        after = self.compare(before, what, position=bundle is self.new)
        if sound:
            moved = end["position"] - first["position"]
            rate = first.get("rate") or 1
            expect(end["playing"], f"{what}: playback stopped")
            expect(
                abs(moved - elapsed * rate) < 1.5,
                f"{what}: audio moved {moved:.1f} s in {elapsed:.1f} s",
            )
        again = [t for _, _, t in origin.requests if "/api/blob" in t]
        expect(len(again) < 10, f"{what}: {len(again)} blobs were downloaded again")
        return (
            f"{seen['before']} -> {seen['after']} in {spent:.2f} s, {'audio went on' if sound else 'without playback'}, "
            "nothing lost, position "
            f"{before['share']:.3f} -> {after['share']:.3f}"
        )

    def run(self):
        self.record("prepare the old app", self.prepare)
        self.record("interrupted download", self.interrupted)
        self.record("update to the new bundle", lambda: self.switch(self.old, self.new, "update"))
        self.record("back to the old bundle", lambda: self.switch(self.new, self.old, "rollback"))
        self.record(
            "update again", lambda: self.switch(self.old, self.new, "second update")
        )
        self.record("cold start after the update", self.cold)
        self.record("playback through the updates", self.played)

    def played(self):
        """The switches above checked it; this only says whether they could."""
        if self.silent:
            raise Unclear(self.silent)
        return "went on through every switch"

    def cold(self):
        page = self.page
        if not self.silent:
            page.stop_playback()
        time.sleep(2)
        before = self.stable()
        page.launch()
        time.sleep(4)
        expect(running_version(page) == self.new.version, "the update did not survive")
        self.compare(before, "cold start")
        return "new bundle, same settings, position and downloads"

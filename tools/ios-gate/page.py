"""Finding, touching and reading the reader's page through a device.

A device offers js(body), gesture(*strokes), type(text), launch(), terminate(),
home(), resume(), audio(command) and screenshot(path); see device.py.
"""
import json
import os
import time

READER = "[data-lv-scroller=reader]"
CLOSE = '[role=dialog] [aria-label="Close"]'
PLAY = '[aria-label="Play"]'
PAUSE = '[aria-label="Pause"]'
PLAYBACK = '[aria-label="Playback"]'

# The visible, topmost element for `label:`, `text:` or a CSS selector. An
# element that something covers is not returned, so a tap always reaches it.
FIND = """
const query = %s;
const prefix = (value) => (value || '').trim();
let found;
if (query.startsWith('label:'))
  found = [...document.querySelectorAll('[aria-label]')]
    .filter((e) => prefix(e.getAttribute('aria-label')).startsWith(query.slice(6)));
else if (query.startsWith('text:'))
  found = [...document.querySelectorAll(
    'button,a,label,[role=button],[role=option],[role=tab],[role=menuitem]')]
    .filter((e) => prefix(e.textContent).startsWith(query.slice(5)));
else found = [...document.querySelectorAll(query)];
const element = found.find((e) => {
  const r = e.getBoundingClientRect();
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  if (!r.width || !r.height || x < 0 || y < 0 || x > innerWidth || y > innerHeight)
    return false;
  const top = document.elementFromPoint(x, y);
  return !!top && (e.contains(top) || (e.tagName === 'INPUT' && top.contains(e)));
});
"""

DIALOG = """
const open = [...document.querySelectorAll('[role=dialog]')]
  .filter((e) => getComputedStyle(e).visibility === 'visible' && !e.closest('[inert]'))
  .map((e) => {
  const r = e.getBoundingClientRect();
  return { label: e.getAttribute('aria-label') || '', x: r.x, y: r.y, w: r.width, h: r.height };
}).filter((r) => r.w && r.y < innerHeight - 40 && r.y + r.h > 40 && r.x < innerWidth - 40);
return open[open.length - 1] || null;
"""


# What the page hears of the finger that drags a sheet. Only counts movements.
POINTERS = """
const heard = [], stop = new AbortController();
let moves = 0;
for (const kind of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel',
  'lostpointercapture', 'touchstart', 'touchend', 'touchcancel'])
  addEventListener(kind, (e) => {
    if (kind === 'pointermove') { moves++; return; }
    if (heard.length < 200)
      heard.push([Date.now(), kind, Math.round(e.clientX ?? -1), Math.round(e.clientY ?? -1)]);
  }, { capture: true, passive: true, signal: stop.signal });
globalThis.__gatePointers = { stop() {
  stop.abort();
  const sheet = [...document.querySelectorAll('[role=dialog]')].map((e) => ({
    label: e.getAttribute('aria-label'), transform: getComputedStyle(e).transform,
    style: e.getAttribute('style'), moving: 'detentMoving' in e.dataset,
    visible: getComputedStyle(e).visibility,
  }));
  return { heard, moves, sheet, now: Date.now() };
} };
"""


# Whether the reader that was just shown stays, looked at 60 times a second for as long
# as its opening animation takes. Reads no text: that is slow in a long chapter.
STAYS = """
const begun = performance.now();
let gone = null, back = null;
return new Promise((done) => {
  const look = () => {
    const now = Math.round(performance.now() - begun);
    const here = !!document.querySelector('%s');
    if (!here && gone === null) gone = now;
    if (here && gone !== null && back === null) back = now;
    if (now < 1200) return setTimeout(look, 16);
    done(globalThis.__gateOpen === undefined ? 'the page was loaded anew'
      : gone === null ? null
      : `it went away after ${gone} ms, ${back === null ? 'for good' : `for ${back - gone} ms`}`);
  };
  look();
});
""" % READER


class Missing(RuntimeError):
    pass


class Page:
    def __init__(self, device):
        self.device = device
        self.js = device.js
        self.width, self.height = 0, 0
        self.side = "new"  # the bundle under test

    def measure(self):
        self.width, self.height = self.js("return [innerWidth, innerHeight]")

    def wait(self, condition, seconds=15, what=None):
        """Wait for a JavaScript expression; return how long that took."""
        begun = time.monotonic()
        while time.monotonic() - begun < seconds:
            if self.js(f"return !!({condition})"):
                return time.monotonic() - begun
            time.sleep(0.1)
        raise Missing(what or condition[:80])

    def box(self, query):
        return self.js(
            FIND % json.dumps(query)
            + "if (!element) return null; const r = element.getBoundingClientRect();"
            "return { x: r.x, y: r.y, w: r.width, h: r.height };"
        )

    def text(self, query):
        return self.js(
            FIND % json.dumps(query) + "return element ? element.textContent : null"
        )

    def tap_at(self, x, y):
        return self.device.gesture([(0, x, y), (0.05, x, y)])

    def tap(self, query, seconds=8):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            box = self.box(query)
            if box:
                sent = self.tap_at(box["x"] + box["w"] / 2, box["y"] + box["h"] / 2)
                return dict(box, sent=sent)
            time.sleep(0.15)
        raise Missing(query)

    @staticmethod
    def stroke(x1, y1, x2, y2, seconds=0.25, hold=0.0):
        """The points of one finger that moves in a straight line."""
        steps = max(6, int(seconds * 60))
        points = [
            (seconds * i / steps, x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps)
            for i in range(steps + 1)
        ]
        if hold:
            points.append((seconds + hold, x2, y2))
        return points

    def drag(self, *line, **options):
        return self.device.gesture(self.stroke(*line, **options))

    def flick(self, up=True, reach=0.42):
        x = self.width * (0.45 if self.width < 600 else 0.6)
        start = 0.72 if up else 0.3
        end = start - reach if up else start + reach
        self.drag(x, self.height * start, x, self.height * end, 0.13)

    def save(self, name, value):
        """Keep evidence of a check beside the result."""
        path = os.path.join(self.device.log_dir, f"{self.device.kind}-{name}.json")
        with open(path, "w", encoding="utf-8") as out:
            json.dump(value, out, indent=1, ensure_ascii=False)

    # -- places ---------------------------------------------------------------

    def ready(self, seconds=40):
        self.wait(
            "document.querySelector('#root *') && globalThis.__LV_BOOTED__ === true",
            seconds, "the reader did not start",
        )  # fmt: skip
        self.measure()

    def launch(self):
        self.device.launch()
        self.ready()

    def on_shelf(self):
        return self.box("label:Sort & Filter") is not None

    def shelf(self):
        for _ in range(6):
            if self.on_shelf():
                time.sleep(0.6)
                if self.on_shelf():
                    return
            elif self.dialog():
                self.dismiss()
            else:
                self.js("location.hash = ''")
            time.sleep(0.8)
        raise Missing("the shelf")

    def open(self, path, rendition="text"):
        """Open a chapter by its address. One that does not stay is a failure, not
        something to wait for: a person would see it flash."""
        extra = "&lang=en&rendition=audio" if rendition == "audio" else ""
        target = json.dumps("#" + path.replace("/", "%2F") + extra)
        # The chapter that is left stays on screen until the new one is loaded.
        self.js(
            f"const target = {json.dumps('#' + path)};"
            f"const reader = document.querySelector('{READER}');"
            "const here = decodeURIComponent(location.hash).startsWith(target);"
            "globalThis.__gateLeft = !here && reader?.getBoundingClientRect().width"
            " ? reader.textContent.slice(0, 300) : null;"
            "globalThis.__gateOpen = true;"
            f"location.hash = {target}"
        )
        self.wait(
            f"(() => {{ const reader = document.querySelector('{READER}');"
            "const text = reader?.textContent || '';"
            "return text.length > 400 && text.slice(0, 300) !== globalThis.__gateLeft; })()",
            20, f"chapter {path}",
        )  # fmt: skip
        problem = self.js(STAYS)
        if problem:
            raise Missing(f"chapter {path} was shown, but {problem}")

    def reader_top(self):
        return self.js(f"return document.querySelector('{READER}')?.scrollTop ?? null")

    def reader_share(self):
        """Where the reader stands in the chapter, from 0 to 1."""
        return self.js(
            f"const e = document.querySelector('{READER}');"
            "return e ? e.scrollTop / Math.max(1, e.scrollHeight - e.clientHeight) : null"
        )

    def shelf_top(self):
        return self.js(
            """const all = [...document.querySelectorAll('[data-lv-scroller]')]
              .filter((e) => e.getBoundingClientRect().width && e.dataset.lvScroller !== 'reader');
              return all.length ? Math.max(...all.map((e) => e.scrollTop)) : null"""
        )

    # -- sheets ---------------------------------------------------------------

    def dialog(self):
        return self.js(DIALOG)

    def dismiss(self):
        """Drag the open sheet away, or tap beside a dialog that has no drag."""
        self.js(POINTERS)
        tried = []
        for attempt in range(6):
            box = self.dialog()
            if not box:
                self.js("globalThis.__gatePointers?.stop()")
                return
            sent = None
            if attempt and self.box(CLOSE):
                self.tap(CLOSE)  # a full-height sheet may scroll instead
            elif box["y"] + box["h"] < self.height - 20:
                sent = self.tap_at(8, self.height * 0.5)
            else:
                x = box["x"] + box["w"] / 2
                top = max(box["y"], 0) + (14 if box["y"] > 30 else 78)
                sent = self.drag(x, top, x, self.height * 0.93, 0.22)
            tried.append({"box": box, "sent_finished": sent})
            time.sleep(0.6)
        raise Missing(f"the {box['label'] or 'open'} sheet stays; {self.stuck(tried)}")

    def stuck(self, tried):
        """Whether the page heard the fingers that did not move a sheet away."""
        seen = self.js("return globalThis.__gatePointers?.stop() ?? null")
        seen = seen or {"heard": [], "problem": "the page was loaded again meanwhile"}
        pulse = self.device.pulse()
        self.save("sheet-stays", {"tried": tried, "page": seen, "pulse": pulse})
        kinds = [kind for _, kind, *_ in seen["heard"]]
        return (
            f"{len(tried)} attempts, the page heard {kinds.count('pointerdown')} pointers go "
            f"down, {kinds.count('pointerup')} up and {kinds.count('pointercancel')} cancelled; "
            f"in one second: {json.dumps(pulse)}"
        )

    # -- playback -------------------------------------------------------------

    def playing(self):
        return bool((self.device.audio() or {}).get("playing"))

    def press_play(self):
        # A text chapter offers to be read aloud before it shows a player.
        aloud = "label:Read this page aloud"
        self.wait(
            """[...document.querySelectorAll('[aria-label]')].some((e) =>
               /^(Play|Read this page aloud)$/.test(e.getAttribute('aria-label')))""",
            10, "a play control",
        )  # fmt: skip
        self.tap(PLAY if self.box(PLAY) else aloud)

    def play(self, seconds=20):
        """Start playback in the open chapter and wait until it really runs."""
        if not self.playing():
            self.press_play()
        begun = time.monotonic()
        while time.monotonic() - begun < seconds:
            if self.playing():
                return time.monotonic() - begun
            time.sleep(0.15)
        raise Missing("playback did not start")

    def stop_playback(self):
        for _ in range(3):
            if not self.playing():
                return
            if self.box(PAUSE):
                self.tap(PAUSE)
            time.sleep(0.5)

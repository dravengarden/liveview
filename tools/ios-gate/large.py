"""Chapters open while the app takes over an update of a large offline library.

The library (tools/large-library) has the size a reader keeps: about 31,000
bodies, 150 MB and 32,000 paths. It is written into the app's own database, as an
app that downloaded everything holds it, because downloading it takes too long.
"""
import json
import time
import urllib.request

from page import Missing

PORT = 4164
EXTRA = 300  # ms an update may add to the time a chapter takes
EXTRA_ONCE = 1500  # and to a single one, which a busy Mac delays by itself
STUCK = 25  # seconds after which the reader is taken for stuck
OPENS = 12
BOOKS, CHAPTERS = 320, 20  # as in library.ts

OPEN = """
const begun = performance.now();
location.hash = %s;
const shown = () => [...document.querySelectorAll('[data-lv-scroller=reader] h1')]
  .some((e) => e.textContent.includes(%s));
while (!shown() && performance.now() - begun < %d)
  await new Promise((done) => setTimeout(done, 8));
return [Math.round(performance.now() - begun), shown()];
"""

ROOT = """
const answered = (request) => new Promise((done, failed) => {
  request.onsuccess = () => done(request.result);
  request.onerror = () => failed(request.error);
});
const db = await answered(indexedDB.open('liveview-replica'));
const meta = db.transaction('meta').objectStore('meta');
const [complete, pending] = await Promise.all(
  [answered(meta.get('root')), answered(meta.get('root:pending'))]);
db.close();
return pending?.value?.root ?? complete?.value ?? null;
"""


def ask(path):
    with urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}", timeout=120) as answer:
        return answer.read().decode()


def seed(page):
    ask("/gate/hold")
    page.launch()
    script = ask("/gate/seed.js").replace('seedPage("",', "seedPage(%s," % json.dumps(page.origin))
    page.js(
        "globalThis.__gateSeed = 'writing';"
        f"{script}.then(() => {{ globalThis.__gateSeed = 'done'; }},"
        "(error) => { globalThis.__gateSeed = String(error); }); return true;"
    )
    page.wait("globalThis.__gateSeed !== 'writing'", 240, "the large library was not written")
    found = page.js("return globalThis.__gateSeed")
    if found != "done":
        raise RuntimeError(f"the large library was not written: {found}")


def open_chapters(page, count, name):
    """Open chapters in turn from the half of the books that changes and the other
    one; return how long each took. One that does not open ends the check."""
    times = []
    for at in range(count):
        book = 1 + at * 7 % (BOOKS // 2) if at % 2 == 0 else BOOKS // 2 + 1 + at * 5 % (BOOKS // 2)
        chapter = at * 4 % CHAPTERS
        file = f"{chapter:02d}-chapter.md" if chapter else "README.md"
        target = json.dumps(f"#book-{book:03d}%2F{file}&lang=en")
        took, shown = page.js(
            OPEN % (target, json.dumps(f"Place {book}.{chapter}"), STUCK * 1000), STUCK + 10
        )
        times.append(took)
        if not shown:
            raise Missing(f"{name}: chapter {at + 1} did not open within {STUCK} s; {times}")
        time.sleep(0.15)
    return times


def requested_manifest(side):
    """The pinned control predates the versioned body format."""
    expected = "/api/dag" if side == "old" else "/api/dag?body=2"
    return expected in json.loads(ask("/gate/requests"))


def update(page, backend, edition, name, cut):
    """Publish an edition, start the app and open chapters as soon as it has the manifest."""
    ask(f"/gate/publish/{edition}")
    page.launch()
    begun = time.monotonic()
    while not requested_manifest(page.side):
        if time.monotonic() - begun > 60:
            raise Missing(f"{name}: the app never asked for the manifest")
        time.sleep(0.05)
    if cut:
        time.sleep(0.5)  # the manifest is on its way
        backend.origin.stop()
    try:
        times = open_chapters(page, OPENS, name)
        page.wait(f"(await (async () => {{{ROOT}}})()) === 'root-{edition}'", 90,
                  f"{name}: the update was not taken over")  # fmt: skip
        return times
    finally:
        backend.origin.start()


def added(usual, times):
    """What the update added to the chapters, in ms, if that is too much."""
    once = max(times) - max(usual)
    second = sorted(times)[-2] - sorted(usual)[-2]
    return once if once > EXTRA_ONCE else second if second > EXTRA else None


def large_library(page, backend):
    """See the module description."""
    server = backend.children.start(
        [*backend.large_library, PORT], stdout=backend.log("large-library.log")
    )
    usual_upstream = backend.origin.upstream
    page.origin = f"http://127.0.0.1:{backend.origin.port}"
    try:
        begun = time.monotonic()
        while True:
            try:
                ask("/gate/hold")
                break
            except OSError:
                if time.monotonic() - begun > 60:
                    raise RuntimeError("the large library's server did not start") from None
                time.sleep(0.2)
        backend.origin.upstream = PORT
        seed(page)
        ask("/gate/publish/1")
        page.launch()
        time.sleep(3)
        seen = {"usual": open_chapters(page, OPENS, "without an update")}
        seen["network lost"] = update(page, backend, 2, "network lost", cut=True)
        # Back to what is stored: many paths change again and nothing is downloaded.
        seen["online"] = update(page, backend, 1, "online", cut=False)
        page.save(f"large-library-{page.side}", seen)
        slow = {name: added(seen["usual"], times) for name, times in seen.items()}
        slow = {name: most for name, most in slow.items() if most}
        remark = "; ".join(
            f"{name}: median {sorted(times)[len(times) // 2]} ms, slowest {max(times)} ms"
            for name, times in seen.items()
        )
        if slow:
            raise AssertionError(f"chapters wait for the update, {slow} ms longer; {remark}")
        return remark
    finally:
        ask_quietly("/gate/hold")
        try:
            page.js(
                "const open = indexedDB.open('liveview-replica');"
                "const db = await new Promise((done) => { open.onsuccess = () => done(open.result); });"
                "const txn = db.transaction(['blobs', 'paths', 'meta', 'agg'], 'readwrite');"
                "for (const name of txn.objectStoreNames) txn.objectStore(name).clear();"
                "await new Promise((done) => { txn.oncomplete = done; }); db.close(); return true;",
                60,
            )
        except (RuntimeError, OSError):
            pass  # an app that still waits for its database; the next seeding clears it
        backend.origin.upstream = usual_upstream
        backend.children.stop(server)
        page.launch()


def ask_quietly(path):
    try:
        ask(path)
    except OSError:
        pass

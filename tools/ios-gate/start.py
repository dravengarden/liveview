"""Evidence for a reader that does not start after an update.

It tells apart: the app never asked for the new version, a file was refused,
the version was stored but not activated, the page was replaced but its code
did not load, and the code runs but waits for an answer that does not come.
"""
import json
import os
import re

# How far the reader's start came. Older bundles leave no such marks.
STAGES = (
    "return performance.getEntriesByType('mark').filter((m) => m.name.startsWith('lv-boot:'))"
    ".map((m) => [m.name.slice(8), Math.round(m.startTime)])"
)

# A cold start: its frames, its marks, and when its files had arrived.
BOOT = """
const files = performance.getEntriesByType('resource');
const entry = files.find((r) => /\\/index-[^/]+\\.js/.test(r.name));
const page = performance.getEntriesByType('navigation')[0];
return {
  // The Mac's clock when the page began, in ms since 1970.
  at: Math.round(performance.timeOrigin),
  frames: __gate.boot, pace: __gate.pace,
  stages: performance.getEntriesByType('mark').filter((m) => m.name.startsWith('lv-boot:'))
    .map((m) => [m.name.slice(8), Math.round(m.startTime)]),
  page: page ? Math.round(page.responseEnd) : null,
  entry: entry ? Math.round(entry.responseEnd) : null,
};
"""

# Every question has a limit of its own, so one silent service does not hide the
# others. The transactions change nothing: they only show whether one can run.
STATE = """
const ask = async (work) => {
  const begun = performance.now();
  let timer;
  const late = new Promise((done) => { timer = setTimeout(done, 3000, 'NO ANSWER'); });
  const said = await Promise.race([
    Promise.resolve().then(work).catch((e) => `failed: ${e?.name} ${e?.message}`), late,
  ]);
  clearTimeout(timer);
  return [said ?? 'ok', Math.round(performance.now() - begun)];
};
const request = (r) => new Promise((done, fail) => {
  r.onsuccess = () => done(r.result);
  r.onerror = () => fail(r.error);
  r.onblocked = () => fail(new Error('blocked'));
});
const host = (path) => ask(async () => {
  const r = await fetch('lvsync://localhost' + path, { cache: 'no-store' });
  return `${r.status} ${(await r.text()).slice(0, 200)}`;
});
const entry = [...document.scripts].map((s) => s.src).find((s) => /index-[^/]+\\.js/.test(s));
const out = {
  href: location.href.replace(/^[^?#]*/, ''), document: document.readyState,
  visible: document.visibilityState, online: navigator.onLine,
  age_ms: Math.round(performance.now()), booted: globalThis.__LV_BOOTED__ === true,
  splash: !!document.querySelector('#app-splash'), entry: entry ?? null,
  stages: performance.getEntriesByType('mark').filter((m) => m.name.startsWith('lv-boot:'))
    .map((m) => [m.name.slice(8), Math.round(m.startTime)]),
  requests: performance.getEntriesByType('resource')
    .filter((r, i, all) => i < 30 || i >= all.length - 30).map((r) => [
    r.name.replace(/^.*\\//, '').slice(0, 80), r.initiatorType, Math.round(r.startTime),
    Math.round(r.responseEnd), r.responseStatus ?? null]),
};
// The same module, not a second one: this fails if it could not be loaded. That it
// answers says nothing about the end of its code: WebKit does not wait for that.
out.code = entry ? await ask(() => import(entry).then(() => 'loaded')) : null;
out.origins = await host('/origins');
out.current = await host('/appshell/current');
out.databases = await ask(async () => (await indexedDB.databases()).map((d) => d.name));
let base;
out.open = await ask(async () => {
  // Opening a database that is not there would create it.
  const names = (await indexedDB.databases()).map((d) => d.name);
  if (!names.includes('liveview-replica')) return 'no replica';
  base = await request(indexedDB.open('liveview-replica'));
  return `version ${base.version}`;
});
for (const mode of base ? ['readonly', 'readwrite'] : []) {
  out[mode] = await ask(async () => {
    const store = base.transaction([...base.objectStoreNames], mode).objectStore('paths');
    return `${await request(store.count())} paths`;
  });
}
base?.close();
return out;
"""


def shelf_at(record):
    """When the shelf was first drawn, in ms after navigation, or None."""
    return next((f["t"] for f in record["frames"] if f["app"] and f["shelf"]), None)


def slowest(record):
    """The longest step of a cold start, in words."""
    frames = record["frames"]
    steps = [["the page", record.get("page")], ["the entry script", record.get("entry")]]
    steps += [[f"mark {name}", at] for name, at in record["stages"]]
    steps.append(["the reader's first frame", next((f["t"] for f in frames if f["app"]), None)])
    steps.append(["the shelf", shelf_at(record)])
    known = sorted((step for step in steps if step[1]), key=lambda step: step[1])
    if not known:
        return "nothing was recorded"
    before = [0] + [at for _, at in known]
    took, name = max((at - was, name) for (name, at), was in zip(known, before))
    pace = record["pace"]
    return (
        f"longest step {took} ms until {name}; "
        f"longest time without a frame {pace['longest']} ms at {pace['at']} ms"
    )


def native_state(root):
    """What the shell keeps: its current version and whether its files are there."""
    def read(*parts):
        try:
            with open(os.path.join(root, *parts), encoding="utf-8") as source:
                return source.read()
        except OSError:
            return None

    found = {name: read(name) for name in ("current", "embedded-current", "versions")}
    held = re.sub(r"[^A-Za-z0-9]", "_", (found["current"] or "").strip())
    listed = read("roots", held, "manifest.json") if held else None
    assets = json.loads(listed).get("assets", []) if listed else []
    found["index"] = bool(held) and read("roots", held, "index.html") is not None
    found["assets"] = len(assets)
    found["missing"] = [
        name for name in assets if not os.path.exists(os.path.join(root, "files", name))
    ]
    found["stored"] = sorted(os.listdir(os.path.join(root, "roots"))) if held else []
    return found


def transfers(origin):
    """What the app asked of the server's update routes, without repeats."""
    asked = [target for _, _, target in list(origin.requests) if "/app-dist/" in target]
    return {
        "manifest": sum(1 for target in asked if target.endswith("manifest.json")),
        "files": [t.rsplit("/", 1)[1] for t in asked if not t.endswith("manifest.json")],
        "served": list(origin.bundle_files),
    }


def verdict(found, wanted):
    """The first step of an update that did not happen, in words."""
    page, native, sent = found.get("page"), found.get("native"), found["server"]
    if not isinstance(page, dict):
        return f"the page does not answer: {page}"
    if wanted not in (page["entry"] or ""):
        if not sent["manifest"]:
            return "the app never asked for a new version"
        if isinstance(native, dict) and wanted in (native["current"] or ""):
            return "the new version is active, but the page was not replaced by it"
        refused = sorted(set(sent["files"]) - set(sent["served"]))
        if refused:
            return f"the server did not deliver {', '.join(refused[:3])}"
        return (
            f"the app asked {sent['manifest']} times and fetched {len(sent['files'])} files, "
            "but activated nothing"
        )
    silent = [
        name for name in ("origins", "databases", "open", "readonly", "readwrite")
        if page.get(name) and page[name][0] == "NO ANSWER"
    ]  # fmt: skip
    code = (page.get("code") or ["was not found"])[0]
    stage = page["stages"][-1][0] if page["stages"] else "none"
    return (
        f"the page was replaced; its code: {code}; the reader "
        f"{'started' if page['booted'] else 'did not start'}; last stage: {stage}; "
        f"without an answer: {', '.join(silent) or 'nothing'}"
    )


def examine(page, origin, wanted, name):
    """Save what can be seen from every side; return the finding in words.

    Evidence is never worth the result: whatever fails here is only noted.
    """
    found = {"wanted": wanted, "server": transfers(origin)}
    for side, look in (
        ("page", lambda: page.js(STATE)),
        ("native", lambda: native_state(page.device.web_root())),
    ):
        try:
            found[side] = look()
        except Exception as problem:
            found[side] = f"{type(problem).__name__}: {problem}"
    try:
        said = verdict(found, wanted)
        found["verdict"] = said
        page.save(name, found)
        if isinstance(found["page"], dict):  # otherwise the bridge has reported already
            page.device.examine()  # what the web process is doing
    except Exception as problem:
        said = f"no evidence: {problem}"
    return f"{said} ({page.device.kind}-{name}.json)"

// Opens chapters of a large offline library while the app takes over an update of
// it, in WebKit with a database on disk, with and without a network, and says how
// much longer they take than without an update.
//
//   nix develop .#webkit -c just library-gate [--dist DIR] [--cache DIR] [--out DIR]
//
// Exit 0: passed. 1: a chapter was late, did not open or was not whole.

import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BOOKS, CHAPTERS, chapterName, REWRITTEN_BOOKS, slugOf, titleOf } from "./library.ts";
import { type LibraryServer, startLibraryServer } from "./server.ts";

/** What an update may add to the time that nine chapters in ten take. */
const EXTRA_MS = 300;
/** What it may add to the slowest one, which a busy machine delays by itself. */
const EXTRA_ONCE_MS = 1_500;
/** No chapter that is stored may ever take this long, with or without an update. */
const SLOWEST_MS = 3_000;
/** After this the reader is taken for stuck. */
const GIVE_UP_MS = 45_000;
const UPDATE_LIMIT_MS = 240_000;
/** Raised with every change of what the stored profile holds. */
const PROFILE = "large-library-3";

interface PageLike {
  goto(url: string): Promise<unknown>;
  title(): Promise<string>;
  evaluate<T, A>(work: (argument: A) => T | Promise<T>, argument: A): Promise<T>;
  addInitScript(work: () => void): Promise<void>;
  screenshot(options: { path: string }): Promise<unknown>;
}
interface ContextLike {
  newPage(): Promise<PageLike>;
  setOffline(offline: boolean): Promise<void>;
  close(): Promise<void>;
}
interface WebKit {
  launchPersistentContext(profile: string, options: object): Promise<ContextLike>;
}

const flag = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1] ?? fallback;
};
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; run this in the webkit shell`);
  return value;
};

const root = resolve(import.meta.dir, "../..");
const dist = resolve(flag("dist", join(root, "web/dist")));
const cache = resolve(flag("cache", join(process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"), "liveview-gate")));
const out = resolve(flag("out", join(tmpdir(), "large-library-gate")));
// SAFETY: the part of Playwright's API used here.
const { webkit } = await import(join(required("PLAYWRIGHT_CORE"), "index.mjs")) as { webkit: WebKit };
const open = (profile: string): Promise<ContextLike> =>
  webkit.launchPersistentContext(profile, {
    executablePath: required("WEBKIT"),
    headless: true,
    viewport: { width: 390, height: 844 },
  });

const PORT = 4164; // the profile belongs to this origin

async function seeded(server: LibraryServer): Promise<string> {
  const profile = join(cache, PROFILE);
  if (existsSync(profile)) return profile;
  mkdirSync(cache, { recursive: true });
  const fresh = mkdtempSync(join(cache, "seeding-"));
  const context = await open(fresh);
  const page = await context.newPage();
  await page.goto(`${server.origin}/gate/seed`);
  while (await page.title() === "seeding") await Bun.sleep(500);
  const title = await page.title();
  await context.close();
  if (title !== "seeded") throw new Error(`the library was not written: ${title}`);
  renameSync(fresh, profile);
  return profile;
}

/** In the page: note every time that the main thread was busy at a stretch. */
function watch(): void {
  const seen = { frames: [] as number[] };
  Object.assign(globalThis, { __gate: seen });
  let last = performance.now();
  const frame = (): void => {
    const now = performance.now();
    if (now - last > 50) seen.frames.push(Math.round(now - last));
    last = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

interface Opened {
  readonly ms: number;
  readonly title: string;
  readonly shown: boolean;
}

/** Open a chapter by its address, as Back and a link do, until its text shows. */
const openChapter = (page: PageLike, book: number, chapter: number): Promise<Opened> =>
  page.evaluate(async ({ path, title, limit }) => {
    const begun = performance.now();
    location.hash = `#${encodeURIComponent(path)}&lang=en`;
    const shown = (): boolean =>
      document.querySelector("[data-lv-scroller=reader] h1")?.textContent?.includes(title) === true;
    while (!shown() && performance.now() - begun < limit) await new Promise((done) => setTimeout(done, 8));
    return { ms: Math.round(performance.now() - begun), title, shown: shown() };
  }, { path: `${slugOf(book)}/${chapterName(chapter)}`, title: titleOf(book, chapter), limit: GIVE_UP_MS });

const appliedRoot = (page: PageLike): Promise<string> =>
  page.evaluate(async () => {
    const answered = <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise((done, failed) => {
        request.onsuccess = () => done(request.result);
        request.onerror = () => failed(request.error);
      });
    const db = await answered(indexedDB.open("liveview-replica"));
    try {
      const meta = db.transaction("meta").objectStore("meta");
      const [complete, pending] = await Promise.all([answered(meta.get("root")), answered(meta.get("root:pending"))]);
      return pending?.value.root === undefined ? String(complete?.value) : `pending ${pending.value.root}`;
    } finally {
      db.close();
    }
  }, undefined);

/** Whether every chapter, its transcript and units are stored in one version. */
const whole = (page: PageLike): Promise<string[]> =>
  page.evaluate(async () => {
    const answered = <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise((done, failed) => {
        request.onsuccess = () => done(request.result);
        request.onerror = () => failed(request.error);
      });
    const db = await answered(indexedDB.open("liveview-replica"));
    const txn = db.transaction(["paths", "blobs"]);
    const [paths, keys, absent] = await Promise.all([
      answered(txn.objectStore("paths").getAll()),
      answered(txn.objectStore("blobs").getAllKeys()),
      answered(txn.objectStore("blobs").index("by-present").getAllKeys(0)),
    ]);
    db.close();
    const stored = new Set(keys);
    for (const key of absent) stored.delete(key);
    const byPath = new Map(paths.map((rec) => [rec.path, rec]));
    const wrong: string[] = [];
    for (const rec of paths) {
      if (!stored.has(rec.hash)) wrong.push(`${rec.path} has no body`);
      if (rec.kind !== "text") continue;
      for (const part of ["spoken", "units"]) {
        if (byPath.get(`${rec.path}#${part}`)?.hash !== `${rec.hash}:${part}`) wrong.push(`${rec.path} is of two versions`);
      }
    }
    return wrong.slice(0, 5);
  }, undefined);

const percentile = (values: readonly number[], share: number): number =>
  values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] ?? 0;

interface Story {
  readonly name: string;
  readonly opens: readonly Opened[];
  readonly updateMs: number;
  readonly longestFrameMs: number;
  readonly wrong: readonly string[];
  /** How many packs the app asked for. */
  readonly packs: number;
}

/** Start the app on the stored library; `update` publishes a new edition first,
 *  and `cut` takes the network away as soon as the app has its manifest. */
async function story(
  name: string,
  server: LibraryServer,
  profile: string,
  { update, cut }: { readonly update: boolean; readonly cut: boolean },
): Promise<Story> {
  const run = mkdtempSync(join(cache, "run-"));
  cpSync(profile, run, { recursive: true });
  server.cut = false;
  server.publish(update ? 2 : 1);
  const context = await open(run);
  try {
    const page = await context.newPage();
    await page.addInitScript(watch);
    const begun = Date.now();
    await page.goto(server.origin);
    if (update) {
      while (!server.requests.includes("/api/dag?body=2")) {
        if (Date.now() - begun > UPDATE_LIMIT_MS) throw new Error("the app never asked for the manifest");
        await Bun.sleep(10);
      }
      if (cut) {
        await Bun.sleep(400); // the manifest is on its way
        server.cut = true;
        await context.setOffline(true);
      }
    } else await Bun.sleep(3_000);
    const from = Date.now();
    const opens: Opened[] = [];
    let updateMs = 0;
    // Until the update is through, and some chapters more. The first half of the
    // books changes; the odd ones here do, the even ones do not.
    for (let at = 0; ; at++) {
      const book = at % 2 === 0 ? 1 + (at * 7) % (BOOKS / 2) : BOOKS / 2 + 1 + (at * 5) % (BOOKS / 2);
      opens.push(await openChapter(page, book, (at * 4) % CHAPTERS));
      if (!opens.at(-1)?.shown) {
        await page.screenshot({ path: join(out, `${name}-${at}.png`) });
        break;
      }
      await Bun.sleep(150);
      if (updateMs === 0) {
        const root = update ? await appliedRoot(page) : "root-1";
        const done = !update ? "root-1" : cut ? "pending root-2" : "root-2";
        if (root === done) updateMs = Date.now() - from;
      }
      if (updateMs > 0 && opens.length >= 24) break;
      if (Date.now() - from > UPDATE_LIMIT_MS) break;
    }
    const frames = await page.evaluate(() =>
      (globalThis as unknown as { __gate: { frames: number[] } }).__gate.frames, undefined);
    const packs = server.requests.filter((address) => address.startsWith("/api/pack")).length;
    const wrong = await whole(page);
    // The lists, and each of the rewritten books.
    if (update && !cut && packs !== 1 + REWRITTEN_BOOKS) wrong.push(`the app asked for ${packs} packs`);
    return { name, opens, updateMs, longestFrameMs: Math.max(0, ...frames), wrong, packs };
  } finally {
    await context.close();
    rmSync(run, { recursive: true, force: true });
  }
}

mkdirSync(out, { recursive: true });
const server = startLibraryServer(dist, PORT);
let failed = false;
try {
  const profile = await seeded(server);
  const stories = [
    await story("without an update", server, profile, { update: false, cut: false }),
    await story("update, online", server, profile, { update: true, cut: false }),
    await story("update, network lost", server, profile, { update: true, cut: true }),
  ];
  const usual = (stories[0]?.opens ?? []).map(({ ms }) => ms);
  for (const { name, opens, updateMs, longestFrameMs, wrong, packs } of stories) {
    const times = opens.map(({ ms }) => ms);
    const slowest = Math.max(...times);
    const extra = percentile(times, 0.9) - percentile(usual, 0.9);
    const problems = [
      ...opens.filter(({ shown }) => !shown).map(({ title }) => `${title} did not open`),
      ...(extra > EXTRA_MS ? [`chapters take ${extra} ms longer than without an update`] : []),
      ...(slowest > Math.max(...usual) + EXTRA_ONCE_MS || slowest > SLOWEST_MS ? [`a chapter took ${slowest} ms`] : []),
      ...(updateMs === 0 ? ["the update did not finish"] : []),
      ...wrong,
    ];
    failed ||= problems.length > 0;
    console.log(
      `${problems.length > 0 ? "FAIL" : "ok  "} ${name}: ${opens.length} chapters, median ` +
        `${percentile(times, 0.5)} ms, nine in ten ${percentile(times, 0.9)} ms, slowest ${slowest} ms; update ${updateMs} ms; longest frame ${longestFrameMs} ms; ${packs} packs`,
    );
    for (const problem of problems) console.log(`       ${problem}`);
  }
  writeFileSync(join(out, "large-library.json"), JSON.stringify({ usual, stories }, null, 1));
} finally {
  server.stop();
}
process.exit(failed ? 1 : 0);

import {v1} from "./v1.ts";
import { voices } from "./voices.ts";
import { protection } from "./protection.ts";
import { publication } from "./publication.ts";
import { remoteImport } from "./import.ts";
import { scale } from "./scale.ts";
import { edge } from "./edge.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, chmodSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";
import { fixture } from "./fixture.ts";
import { local } from "../local.ts";
import { load, snapshot, schema } from "../import.ts";
import { hash, random } from "../src/cardea.ts";
import { digest, day, now } from "../src/store.ts";
import { routes } from "../src/routes.ts";
import { keys } from "../src/internal.ts";
import vectors from "../../src/auth/testdata/hybrid-v1.json";

const dir = mkdtempSync(resolve(tmpdir(), "lv-worker-"));
const [client, issuer] = vectors.keys;
const hex = (s: string) => Buffer.from(s, "base64url").toString("hex");
const origin = "https://reader.example.org",
  key = random(12),
  hawk = key + random(20),
  session = key + random(20);
const issuerBuild = await Bun.build({ entrypoints: ["test/issuer.ts"], target: "browser" });
if (!issuerBuild.success) throw new AggregateError(issuerBuild.logs);
const issuerSource = await issuerBuild.outputs[0]!.text();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => new Response("<html></html>", { headers: { "content-type": "text/html" } }),
});
const bindings = {
  PUBLIC_ORIGIN: origin,
  ALLOWED_ORIGINS: [server.url.origin],
  ISSUER: "https://issuer.example.org/v4",
  CLIENT_ID: random(16),
  CARDEA_SEED: hex(client!.seed),
  CLIENT_KID: client!.key_id,
  ISSUER_SEED: hex(issuer!.seed),
  ISSUER_KID: issuer!.key_id,
  PINNED_IDS: [issuer!.key_id],
  KEY_GENERATION: 1,
  CAPABILITY_GENERATION: 1,
  ACCOUNT_EPOCH: 1,
  ALLOWED_SUBJECTS: ["reader"],
  HAWK: hawk,
};
const mf = local(bindings, undefined, issuerSource);
let rust: ReturnType<typeof Bun.spawn> | undefined;
const authFile = dir + "/auth.db";
const authRow = (token: string, id: string, ends: number) =>
  hash(token).then((h) => [id, h, "reader", "app", id, id, now(), now(), ends, ends, null]);
const address = "127.0.0.1";
const temp = Bun.serve({ hostname: address, port: 0, fetch: () => new Response() });
const rustBase = temp.url.origin;
temp.stop(true);
const base = (await mf.ready).origin;
function request(
  path: string,
  init: { method?: string; headers?: Headers | Record<string, string>; body?: string } = {},
  token = session,
  remote = base,
) {
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("authorization", "Bearer " + token);
    if (token !== hawk) headers.set("x-lv-" + token.slice(0, 16).toLowerCase(), "1");
  }
  return fetch(remote + path, { ...init, headers, redirect: "manual", signal: AbortSignal.timeout(15000) });
}
const json = (data: unknown, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(data),
});
const put = (data: unknown) => json(data, "PUT");
const machine = (path: string, data?: unknown) =>
  request("/internal/" + path, data === undefined ? {} : json(data), hawk);
const f = await fixture(dir);
const db = await mf.getD1Database("DB");
const auth = await mf.getD1Database("AUTH");
const q = "?path=one/a.md&rendition=text&lang=en";
async function setup() {
  const a = new Database(authFile);
  a.exec(await Bun.file("../src/auth/schema.sql").text());
  a.run("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)", await authRow(session, "reader", now() + 3600));
  a.close();
  chmodSync(authFile, 0o600);
  await remoteImport(dir, authFile, f.omitted);
  const first = local(bindings, dir + "/resume");
  try {
    await assert.rejects(load(first, dir, { stopAfter: 3 }), /interrupted/);
  } finally {
    await first.dispose();
  }
  const restarted = local(bindings, dir + "/resume");
  try {
    assert.equal((await load(restarted, dir)).skipped, 3);
  } finally {
    await restarted.dispose();
  }
  await assert.rejects(load(mf, dir, { auth: authFile, stopAfter: 3 }), /interrupted/);
  await assert.rejects(load(mf, dir), /different snapshot/);
  const result = await load(mf, dir, { auth: authFile });
  assert.equal(result.skipped, 3);
  assert.equal((await load(mf, dir, { auth: authFile })).uploads, 0);
  assert.equal(await (await mf.getR2Bucket("OBJECTS")).head(f.omitted), null);
  const copy = snapshot(dir);
  // Use the same filtered rows and packs as the Worker for Rust comparisons.
  const packs = await db
    .prepare("SELECT slug,pack_hash FROM books")
    .all<{ slug: string; pack_hash: string }>();
  for (const row of packs.results) {
    const h = row.pack_hash,
      bytes = await (await (await mf.getR2Bucket("OBJECTS")).get(h))!.arrayBuffer();
    await Bun.write(dir + "/objects/" + h.slice(0, 2) + "/" + h, bytes);
    copy.run("UPDATE books SET pack_hash=?1 WHERE slug=?2", [h, row.slug]);
    copy.run("INSERT OR IGNORE INTO assets VALUES(?1,'application/vnd.liveview.pack+gzip',?2,0,NULL)", [
      h,
      bytes.byteLength,
    ]);
  }
  writeFileSync(dir + "/liveview.db", copy.serialize());
  copy.close();
  writeFileSync(
    dir + "/key",
    JSON.stringify({
      principal_id: bindings.CLIENT_ID,
      issuer: bindings.ISSUER,
      key_alg: "ed25519-mldsa65",
      key_id: client!.key_id,
      kid: client!.key_id,
      private_key_hex: bindings.CARDEA_SEED,
    }),
    { mode: 0o600 },
  );
  writeFileSync(
    dir + "/auth.toml",
    `issuer="${bindings.ISSUER}"
 public_origin="${origin}"
 key_file="${dir}/key"
 key_generation=1
 capability_generation=1
 account_epoch=1
 id_token_key_ids=["${issuer!.key_id}"]
 allowed_subjects=["reader"]
 database="${authFile}"
 accept_access_token=true
 `,
  );
  rust = Bun.spawn(
    [
      resolve(process.env.CARGO_TARGET_DIR ?? "../target", "release/liveview"),
      "--host",
      address,
      "--port",
      new URL(rustBase).port,
    ],
    {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        LIVEVIEW_AUTH_CONFIG_FILE: dir + "/auth.toml",
        LIVEVIEW_ACCESS_TOKEN: hawk,
        LIVEVIEW_STORE_DIR: dir,
      },
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  for (let i = 0; i < 150; i++) {
    if (rust.exitCode !== null) throw Error("Rust server failed to start");
    if (await fetch(rustBase + "/api/version").catch(() => null)) return;
    await Bun.sleep(40);
  }
  throw Error("server did not start");
}
async function parseFixture<T>(res: Response): Promise<T> {
  assert.equal(res.status, 200);
  return JSON.parse(await res.text());
}
async function compare(
  path: string,
  init: { method?: string; headers?: Headers | Record<string, string>; body?: string } = {},
  token = session,
) {
  const [a, b] = await Promise.all([request(path, init, token), request(path, init, token, rustBase)]);
  const label = path.split("?")[0]!;
  assert.equal(a.status, b.status, label + " status");
  for (const name of [
    "content-type",
    "cache-control",
    "content-range",
    "accept-ranges",
    "x-liveview-auth",
    "location",
    "set-cookie",
    "etag",
  ]) {
    if (name === "etag" && a.headers.has("accept-ranges")) continue;
    if (
      name === "etag" &&
      ["/", "/assets/", "/app-dist/index.html", "/sw.js"].some(
        (x) => x === label || (x !== "/" && label.startsWith(x)),
      )
    )
      continue;
    const norm = (v: string | null) =>
      v?.replace(/; ?charset=utf-8/i, "").replace("text/javascript", "application/javascript");
    assert.equal(norm(a.headers.get(name)), norm(b.headers.get(name)), label + " " + name);
  }
  const type = a.headers.get("content-type") ?? "";
  if (type === "application/json") assert.deepEqual(await a.json(), await b.json(), label);
  else if (type.includes("ndjson")) {
    const parse = (s: string) =>
      s
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
    assert.deepEqual(parse(await a.text()), parse(await b.text()), label);
  } else assert.equal(digest(await a.bytes()), digest(await b.bytes()), label);
}
async function parity() {
  const sources = await Promise.all(
    ["mod", "sign_in"].map((file) => Bun.file("../src/http/" + file + ".rs").text()),
  );
  const rustRoutes = sources.flatMap((t) =>
    Array.from(t.matchAll(/\.add\(\s*"([^"]+)",\s*Access::(\w+),/g), (m) => m[1] + " " + m[2]),
  );
  assert.deepEqual(
    routes
      .filter(([, a]) => a !== "Machine")
      .map(([p, a]) => p + " " + a)
      .sort(),
    rustRoutes.sort(),
  );
  for (const [path, access, methods] of routes) {
    assert.ok(access);
    if (access === "Machine" || access === "Socket") continue;
    const sample = path
      .replace("{slug}", "one")
      .replace("{hash}", f.audio)
      .replace("/app-dist/{*path}", "/app-dist/index.html")
      .replace(
        "/assets/{*path}",
        "/" + (await parseFixture<{ version: string }>(await request("/api/version"))).version,
      )
      .replace("/{*path}", "/sw.js");
    if (access !== "Shell" && access !== "Public")
      await compare(sample, { method: methods.split(" ")[0]! }, "");
    if (!methods.includes("GET")) continue;
    const query = ["/api/file", "/api/spoken", "/api/units", "/api/audio", "/api/marks"].includes(path)
      ? q
      : path === "/api/raw"
        ? "?path=one/a.svg"
        : path === "/auth/start"
          ? "?state=invalid"
          : path.startsWith("/api/")
            ? "?book=one"
            : "";
    await compare(sample + query);
  }
  for (const path of [
    "/api/dag?body=2",
    "/api/manifest/one?body=2",
    "/api/sizes?body=2",
    "/api/file" + q + "&body=2",
    "/api/blob/" + f.doc + "?body=2",
    "/api/audio?path=two/a.md&rendition=text",
  ])
    await compare(path);
  for (const range of [
    "bytes=0-3",
    "bytes=3-",
    "bytes=-6",
    "bytes=3-100",
    "bytes=22-",
    "bytes=-0",
    "bytes=5-3",
    "bytes=0-1,3-4",
  ])
    await compare("/api/audio" + q, { headers: { range } });
  assert.equal(
    (await request("/api/audio" + q, { headers: { range: "bytes=0-3", "if-range": '"other"' } })).status,
    200,
  );
  await compare("/api/ingest", json([]));
  await compare("/api/progress", put({ path: "one/a.md", scroll: 0.2, ts: 90 }));
  await compare("/api/progress?book=one");
  await compare("/api/settings", put({ key: "rate", value: "2", ts: 100 }));
  await compare("/api/settings");
  await compare(
    "/api/library",
    json({ revision: 0, operations: [{ op: "create", id: "one", name: "One" }] }),
  );
  await compare("/api/library", json({ revision: 0, operations: [] }));
  await compare("/api/speech" + q, json({ voice: "en-US-EmmaMultilingualNeural" }));
  await compare("/api/speech-defaults", put({}));
  await compare("/api/speech/one", put({ speech: {} }));
  await compare("/api/speech-preparation", put({ paused: false }));
  await compare("/api/audio/two", put({ on: false, ts: 50 }));
  await compare("/auth/app/session", json({ code: random(), verifier: random() }), "");
  await compare("/auth/logout", json({}), hawk);
  console.log("Rust read and write parity passed");
}
try {
  await v1(dir, bindings);
  await setup();
  await parity();
  const token = await signIn();
  await sockets(token);
  await edge(base, server.url.origin, session);
  await measurements();
  await stateTests();
  await auth.prepare("UPDATE sign_ins SET expires_at=0").run();
  await db.prepare("INSERT INTO usage_day VALUES(1,0,0,0,0,0)").run();
  await (await mf.getWorker("liveview-production")).scheduled({ cron: "17 0 * * *" });
  assert.equal(await auth.prepare("SELECT 1 FROM sign_ins").first(), null);
  assert.equal(await db.prepare("SELECT 1 FROM usage_day WHERE day=1").first(), null);
  await limits();
  await dailyLoops();
  await protection();
  await publication();
  await voices();
  await scale();
} finally {
  server.stop(true);
  if (rust) {
    rust.kill();
    await rust.exited;
  }
  await mf.dispose();
  rmSync(dir, { recursive: true });
}
async function signIn() {
  await windowFor(4);
  const verifier = random(),
    appState = random();
  const started = await request(
    "/auth/start?challenge=" + (await hash(verifier)) + "&state=" + appState,
    {},
    "",
  );
  assert.equal(started.status, 303);
  const location = started.headers.get("location")!;
  assert.ok(location.startsWith(bindings.ISSUER + "/authorize"));
  const state = new URL(location).searchParams.get("request_uri")!.split(":").at(-1);
  const cookie = started.headers.get("set-cookie")!.split(";")[0]!;
  const back = await request("/auth/callback?state=" + state + "&code=" + state, { headers: { cookie } }, "");
  const callback = new URL(back.headers.get("location")!, origin);
  assert.equal(callback.searchParams.get("state"), appState);
  const code = callback.searchParams.get("code");
  const results = await Promise.all(
    Array.from({ length: 8 }, () => request("/auth/app/session", json({ code, verifier }), "")),
  );
  assert.equal(results.filter((r) => r.status === 400).length, 7);
  const token = (await parseFixture<{ token: string }>(results.find((r) => r.ok)!)).token;
  assert.equal(token.slice(0, 16), key);
  assert.equal(Buffer.from(token, "base64url").length, 32);
  assert.equal((await request("/api/books", {}, token)).status, 200);
  const web = await request("/auth/start", {}, "");
  const csrf = new URL(web.headers.get("location")!).searchParams.get("request_uri")!.split(":").at(-1);
  const finish = () =>
    request(
      "/auth/callback?state=" + csrf + "&code=" + csrf,
      { headers: { cookie: web.headers.get("set-cookie")!.split(";")[0]! } },
      "",
    );
  // A phone that lost the answer sends the callback again, here while the first runs.
  const lost = await Promise.all([finish(), finish()]);
  for (const r of lost) assert.equal(r.headers.get("location"), "/");
  const browser = await finish();
  assert.equal(browser.headers.get("location"), "/");
  const sessionOf = (r: Awaited<ReturnType<typeof finish>>) =>
    r.headers.getSetCookie().find((c) => c.startsWith("__Host-liveview_session="));
  for (const r of lost) assert.equal(sessionOf(r), sessionOf(browser));
  assert.equal(
    (await auth.prepare("SELECT count(*) AS n FROM sessions WHERE kind='browser'").first())!.n,
    1,
  );
  assert.equal(
    (await request("/auth/callback?state=" + csrf + "&code=" + csrf, {}, "")).headers.get("location"),
    "/?signin=expired",
  );
  const marker = browser.headers
    .getSetCookie()
    .find((c) => c.startsWith("__Host-liveview_known="))!
    .split(";")[0]!;
  const browserCookie = browser.headers.getSetCookie().find((c) => c.startsWith("__Host-liveview_session="))!;
  assert.ok(browserCookie.includes("=" + key) && browserCookie.includes("SameSite=Strict"));
  const headers = { cookie: browserCookie.split(";")[0]!, "content-type": "application/json" };
  assert.equal(
    (await request("/api/settings", { ...put({ key: "x", value: "y" }), headers }, "")).status,
    503,
  );
  assert.equal(
    (await request("/auth/logout", { ...json({}), headers: { ...headers, origin } }, "")).status,
    200,
  );
  for (const expected of [303, 429]) {
    const r = await request("/auth/start", {}, "");
    assert.equal(r.status, expected);
    if (expected === 303) assert.equal(r.headers.get("location"), "/?signin=busy");
    else assert.equal(r.headers.get("retry-after"), "60");
  }
  const startAs = (ip: string, cookie = "") =>
    request("/auth/start", { headers: { "CF-Connecting-IP": ip, cookie } }, "");
  const outsiders = await Promise.all(Array.from({ length: 8 }, (_, i) => startAs("192.0.2." + (i + 1))));
  assert.equal(outsiders.filter((r) => r.headers.get("location")?.includes("/authorize?")).length, 1);
  assert.ok((await startAs("192.0.2.99", marker)).headers.get("location")?.includes("/authorize?"));
  assert.equal((await startAs("192.0.2.100", marker)).headers.get("location"), "/?signin=busy");
  assert.equal((await auth.prepare("SELECT count(*) AS n FROM sign_ins").first())!.n, 4);
  console.log("Local issuer, app handoff, browser cookie and burst limits passed");
  return token;
}
async function sockets(token: string) {
  function connect(remote: string, t: string) {
    const ws = new WebSocket(remote.replace("http:", "ws:") + "/ws", ["liveview.v1", "lv-session." + t]);
    const queue: unknown[] = [];
    let wake: (() => void) | undefined;
    ws.onmessage = (e) => {
      queue.push(JSON.parse(e.data));
      wake?.();
    };
    ws.onclose = (e) => {
      queue.push(e.code);
      wake?.();
    };
    async function next() {
      if (!queue.length)
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(Error("missing websocket event")), 4000);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      return queue.shift();
    }
    return { ws, next };
  }
  const cloud = connect(base, token),
    plain = connect(rustBase, session);
  try {
    const app = await cloud.next();
    assert.deepEqual(app, await plain.next());
    assert.equal(cloud.ws.protocol, "liveview.v1");
    await mf.unsafeEvictDurableObject("liveview-production", "LiveHub", {
      name: "live",
      webSockets: "hibernate",
    });
    await compare("/api/settings", put({ key: "player", value: "2", ts: 500 }));
    assert.deepEqual(await cloud.next(), await plain.next());
    assert.equal((await request("/auth/logout", json({}), token)).status, 200);
    assert.equal(await cloud.next(), 4401);
    assert.equal((await request("/api/books", {}, token)).status, 401);
  } finally {
    cloud.ws.close();
    plain.ws.close();
  }
  const expiring = key + random(20);
  await auth
    .prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .bind(...(await authRow(expiring, "expiring", now() + 2)))
    .run();
  const expiry = connect(base, expiring);
  try {
    assert.deepEqual(await expiry.next(), {
      type: "AppVersion",
      version: (await parseFixture<{ version: string }>(await request("/app-dist/manifest.json"))).version,
    });
    assert.equal(await expiry.next(), 4401);
  } finally {
    expiry.ws.close();
  }
  console.log("LiveHub hibernation, push and revocation passed");
}
async function measurements() {
  const paths = [
    "/auth/session",
    "/api/root",
    "/api/dag",
    "/api/library",
    "/api/settings",
    "/api/progress/recent",
    "/api/tasks",
    "/api/speech-preparation",
    "/api/sizes",
  ];
  const version = (await parseFixture<{ root: string }>(await request("/api/root"))).root;
  async function measure(action: string, steps: string[], unchanged = false) {
    const counts = { requests: 0, rows_read: 0, rows_written: 0, r2_reads: 0, r2_writes: 0 };
    let preflights = 0;
    for (const path of steps) {
      const h = { ["x-lv-" + key.toLowerCase()]: "1" };
      const headers = new Headers(h);
      if (unchanged && ["/api/root", "/api/dag", "/api/sizes"].includes(path))
        headers.set("if-none-match", '"' + version + '"');
      const pre = await request(
        path,
        {
          method: "OPTIONS",
          headers: {
            origin: "lvsync://localhost",
            "access-control-request-method": "GET",
            "access-control-request-headers": "authorization," + Object.keys(h)[0],
          },
        },
        "",
      );
      assert.ok(pre.ok);
      preflights++;
      const res = await request(path, { headers });
      assert.ok(res.ok || res.status === 304);
      await res.arrayBuffer();
      const measured = JSON.parse(res.headers.get("x-measured")!);
      for (const k of Object.keys(counts) as (keyof typeof counts)[]) counts[k] += measured[k];
    }
    console.log(action, JSON.stringify({ ...counts, preflights }));
  }
  await measure("Unchanged app", paths, true);
  await measure("Downloaded chapter", ["/api/progress?book=one"]);
  await mf.purgeCache();
  await measure("Cold chapter", ["/api/progress?book=one", "/api/file" + q, "/api/units" + q]);
  await mf.purgeCache();
  await measure("New device", [
    "/auth/session",
    "/api/root?body=2",
    "/api/dag?body=2",
    "/api/pack",
    "/api/pack/one",
    "/api/pack/two",
    "/api/blob/" + f.artwork,
    "/api/blob/" + f.doc + "?body=2",
    "/api/blob/" + digest("[]"),
    "/api/settings",
    "/api/library",
    "/api/progress/recent",
  ]);
}
async function stateTests() {
  const edits = Array.from({ length: 24 }, (_, i) => ({
    path: "one/a.md",
    device: "d" + i,
    scroll: i / 30,
    ts: 500 + i,
    block: "a",
    block_share: 0.5,
  })).reverse();
  const writes = await Promise.all(edits.map((e) => request("/api/progress", put(e))));
  assert.ok(writes.every((r) => r.status === 204));
  const latest = await db.prepare("SELECT * FROM progress WHERE path='one/a.md'").first();
  assert.equal(latest!.updated_at, 523);
  assert.equal(latest!.device, "d23");
  assert.ok(latest!.prev_at);
  await request("/api/progress", put({ path: "one/a.md", scroll: 0.5, ts: 524 }));
  assert.equal((await db.prepare("SELECT block FROM progress WHERE path='one/a.md'").first())!.block, null);
  for (const path of ["/invented", "/api/no-route", "/app-bundle/index.html", "/app-dist/invented"]) {
    for (const method of ["GET", "OPTIONS"]) {
      const r = await request(path, { method });
      assert.equal(r.status, 404);
      assert.equal(JSON.parse(r.headers.get("x-measured")!).rows_read, 0);
    }
  }
  for (const table of Object.keys(keys)) {
    const page = await machine("backup/" + table);
    assert.ok(page.ok && Array.isArray(await page.json()));
  }
  assert.equal((await machine("backup/sessions")).status, 404);
  assert.equal((await request("/internal/backup/books")).status, 401);
  const data = "new bytes",
    h = digest(data);
  assert.equal((await request("/internal/objects/" + h, { method: "PUT", body: data }, hawk)).status, 204);
  assert.equal(await (await machine("objects/" + h)).text(), data);
  const state = (
    await parseFixture<{ root_hash: string; policy_revision: number }[]>(
      await machine("publish", { op: "read", statement: ["state"] }),
    )
  )[0]!;
  const lease = await parseFixture<{ token: string }>(await machine("publish", { op: "lease" }));
  assert.ok(lease.token);
  assert.equal((await machine("publish", { op: "lease" })).status, 409);
  const commit = {
    op: "commit",
    token: lease.token,
    expected: state.root_hash,
    revision: state.policy_revision,
    hashes: [h],
    root: digest("next"),
    steps: [],
  };
  assert.equal(
    (
      await machine("publish", {
        ...commit,
        hashes: [digest("missing")],
        steps: [["publish_drop_books", '["one"]']],
      })
    ).status,
    409,
  );
  assert.equal((await parseFixture<unknown[]>(await machine("backup/books"))).length, 2);
  assert.equal((await machine("publish", commit)).status, 204);
  assert.equal((await machine("publish", commit)).status, 409);
  assert.equal((await machine("publish", { op: "release", token: lease.token })).status, 204);
  assert.equal((await request("/api/audio?path=two/a.md&rendition=text")).status, 404);
  assert.equal((await machine("speech", { op: "claim" })).status, 200);
  assert.equal((await request("/api/audio/two", put({ on: true, first: "text/en/a.md" }))).status, 204);
  const claim = async () =>
    await parseFixture<{ job: { attempts: number; recipe: string; lease_token: string } | null }>(
      await machine("speech", { op: "claim" }),
    );
  const pair = await Promise.all([claim(), claim()]);
  const job = pair.find((r) => r.job)?.job;
  assert.ok(job);
  assert.equal(pair.filter((r) => r.job).length, 1);
  const speech = {
    key: ["two", "text", "en", "a.md", ""],
    token: job.lease_token,
    revision: state.policy_revision,
    audio: f.audio,
    marks: f.marks,
    voice: job.recipe,
  };
  assert.equal((await machine("speech", { ...speech, op: "renew" })).status, 204);
  assert.equal((await machine("speech", { ...speech, op: "finish", token: "lost" })).status, 409);
  assert.equal((await machine("speech", { ...speech, op: "finish" })).status, 204);
  assert.equal((await request("/api/audio?path=two/a.md&rendition=text")).status, 200);
  await db.prepare("UPDATE chapters SET audio_hash=NULL,marks_hash=NULL WHERE book_slug='two'").run();
  const missing = await request("/api/audio?path=two/a.md&rendition=text");
  assert.equal(missing.status, 503);
  assert.ok(missing.headers.has("retry-after"));
  for (let i = 1; i <= 3; i++) {
    const { job } = await claim();
    assert.ok(job);
    assert.equal(job.attempts, i);
    const result = await machine("speech", { ...speech, token: job.lease_token, op: "fail" });
    assert.equal(result.status, 204);
  }
  assert.equal((await claim()).job, null);
  await db.prepare("UPDATE speech_jobs SET automatic=1,status='queued',attempts=0").run();
  await db.prepare("UPDATE usage_day SET requests=299 WHERE day=?1").bind(-day()).run();
  assert.ok((await claim()).job);
  await db.prepare("UPDATE speech_jobs SET status='queued',attempts=0").run();
  assert.equal((await claim()).job, null);
  const archiveKey = ["two", "text", "en", "a.md"];
  await db.prepare("DELETE FROM speech_jobs WHERE book_slug='two'").run();
  const missingRows = await parseFixture<{ body_hash: string; content_hash: string }[]>(
    await machine("speech", { op: "missing", book: "two" }),
  );
  const old = missingRows[0]!;
  for (const [body, status] of [
    [digest("wrong"), 409],
    [old.body_hash, 204],
  ] as const) {
    assert.equal(
      (await machine("speech", { op: "script", key: archiveKey, body, script: digest("edited") })).status,
      status,
    );
  }
  const archive = {
    op: "archive",
    key: archiveKey,
    audio: f.audio,
    voice: "archive",
    content: old.content_hash,
  };
  assert.equal((await machine("speech", { ...archive, content: digest("stale") })).status, 409);
  assert.equal((await machine("speech", archive)).status, 204);
  assert.equal((await request("/api/marks?path=two/a.md&rendition=text")).status, 404);
  assert.equal((await request("/api/audio?path=two/a.md&rendition=text")).status, 200);
  assert.equal((await machine("revoke", { id: "absent" })).status, 204);
  assert.equal((await machine("usage")).status, 200);
  console.log(
    "Concurrent progress, publish fence, backup, speech leases, attempts and automatic job cap passed",
  );
}
async function limits() {
  const fresh = key + random(20);
  await auth
    .prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .bind(...(await authRow(fresh, "loop", now() + 3600)))
    .run();
  for (const [path, init, n, status] of [
    ["/api/progress", {}, 3000, 429],
    ["/api/settings", put({ key: "rate", value: "2", ts: 1 }), 120, 503],
  ] as const) {
    for (const t of ["", fresh]) {
      if (t) await windowFor(18);
      for (let i = 0; i <= n; i++) {
        const r = await request(path, init, t);
        assert.equal(
          r.status,
          !t ? ("method" in init ? 503 : 401) : i === n ? status : "method" in init ? 204 : 200,
        );
        if (!t) assert.deepEqual(Object.values(JSON.parse(r.headers.get("x-measured")!)), [0, 0, 0, 0, 0]);
        if (t && i === n) assert.equal(r.headers.get("retry-after"), "60");
        await r.arrayBuffer();
      }
    }
  }
  assert.equal((await request("/api/library", json({}), fresh)).status, 429);
  assert.equal((await request("/auth/logout", json({ everywhere: true }))).status, 200);
  assert.equal((await request("/api/books", {}, fresh)).status, 401);
  console.log("Per-session request and write loops passed");
}
async function windowFor(seconds: number) {
  const left = 60000 - (Date.now() % 60000);
  if (left < seconds * 1000) await Bun.sleep(left + 20);
}
async function dailyLoops() {
  for (const [column, limit] of Object.entries({
    requests: 50000,
    rows_read: 50000000,
    rows_written: 10000,
    r2_reads: 50000,
    r2_writes: 2000,
    manual: 0,
    lifted: 0,
  })) {
    const instance = local(bindings);
    try {
      const remote = (await instance.ready).origin;
      const d = await instance.getD1Database("DB");
      await schema(d);
      const a = await instance.getD1Database("AUTH");
      await schema(a, true);
      await a
        .prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .bind(...(await authRow(session, "cost", now() + 3600)))
        .run();
      const send = (
        p: string,
        token: string,
        init: { method?: string; headers?: Headers | Record<string, string>; body?: string } = {},
      ) => request(p, init, token, remote);
      await d.prepare("INSERT INTO usage_day VALUES(?1,0,0,0,0,0)").bind(day()).run();
      if (column === "manual") await d.prepare("UPDATE server_state SET mode='saver'").run();
      else if (column === "lifted") {
        await d.prepare("UPDATE usage_day SET requests=50000").run();
        assert.equal((await send("/internal/usage", hawk, put({ lift: true }))).status, 200);
      } else
        await d
          .prepare("UPDATE usage_day SET " + column + "=?1")
          .bind(limit - 1)
          .run();
      for (let i = 0; i < 10; i++) {
        const invalid = await send("/api/books", key + random(20));
        assert.equal(invalid.status, 401);
        assert.equal(JSON.parse(invalid.headers.get("x-measured")!).requests, 0);
      }
      if (limit) {
        const run = async (i: number) => {
          if (i === 0) {
            if (column === "rows_read") return send("/api/books", session);
            if (column === "rows_written")
              return send("/api/progress", session, put({ path: "one/a.md", scroll: 1 }));
            if (column === "r2_reads") return send("/internal/objects/" + f.audio, hawk);
            if (column === "r2_writes")
              return send("/internal/objects/" + digest("test"), hawk, { method: "PUT", body: "test" });
          }
          return send("/api/progress", session);
        };
        for (let i = 0; i < 200; i++) {
          const r = await run(i);
          if (i > 0) {
            assert.equal(r.status, 503, column);
            continue;
          }
          assert.equal(
            r.status,
            i === 0 && column === "r2_reads"
              ? 404
              : (i === 0 && column.endsWith("written")) || (i === 0 && column === "r2_writes")
                ? 204
                : 200,
            column + " " + i,
          );
          await r.arrayBuffer();
        }
        const row = await d.prepare("SELECT * FROM usage_day WHERE day=?1").bind(day()).first();
        assert.ok(Number(row![column]) >= limit);
        assert.equal(row!.requests, column === "requests" ? 50000 : 1);
      }
      for (let i = 0; i < 4; i++) {
        const stopped = await send("/api/books", session);
        if (column === "lifted") {
          assert.equal(stopped.status, 200);
          continue;
        }
        assert.equal(stopped.status, 503, column);
        assert.equal(stopped.headers.get("x-liveview-mode"), "saver");
        assert.ok(Number(stopped.headers.get("retry-after")) > 0);
        if (!i) await d.prepare("UPDATE server_state SET mode='normal',lifted_day=?1").bind(day()).run();
      }
    } finally {
      await instance.dispose();
    }
  }
  console.log("All five UTC day budgets, manual saver, cached refusal and one-day lift passed");
}

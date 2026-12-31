// From the repository root after building the binary and Worker:
// nix develop -c bash -c 'cd worker && bun ../tests/remote.ts'
import { local } from "../worker/local.ts";
import { fixture } from "../worker/test/fixture.ts";
import { schema } from "../worker/import.ts";
import { digest } from "../worker/src/store.ts";
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

const dir = mkdtempSync(resolve(tmpdir(), "lv-home-"));
const secret = randomBytes(36).toString("base64url");
const mf = local({ HAWK: secret });
const bin = resolve(process.env.CARGO_TARGET_DIR ?? "../target", "release/liveview");
const config = dir + "/liveview.toml";
const credential = dir + "/service";
const env = { PATH: process.env.PATH, LIVEVIEW_STORE_DIR: dir };
const configure = (address: string) =>
  writeFileSync(
    config,
    '[[book]]\nlabel="Test"\nsource="corpus"\n[server.remote]\naddress="' +
      address +
      '"\ncredential_file="' +
      credential +
      '"\n',
  );
async function run(...args: string[]) {
  const proc = Bun.spawn([bin, "--config", config, "remote", ...args], {
    cwd: dir,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([proc.exited, proc.stdout.text(), proc.stderr.text()]);
  assert(!out.includes(secret) && !err.includes(secret));
  return { code, out, err };
}
async function ok(...args: string[]) {
  const v = await run(...args);
  assert.equal(v.code, 0, v.err + v.out);
  return v.out.trim();
}
async function until(test: () => Promise<boolean>) {
  for (let i = 0; i < 180; i++) {
    if (await test()) return;
    await Bun.sleep(100);
  }
  throw Error("timed out");
}
let server: ReturnType<typeof Bun.spawn> | undefined;
try {
  const f = await fixture(dir);
  const db = await mf.getD1Database("DB");
  await schema(db);
  const address = (await mf.ready).origin;
  configure(address);
  writeFileSync(credential, secret + "wrong", { mode: 0o600 });
  assert.match((await run("publish")).err, /401/);
  writeFileSync(credential, secret);
  const source = new Database(dir + "/liveview.db");
  const last = source
    .query("SELECT max(content_hash) AS hash FROM assets WHERE mime LIKE 'application/vnd.liveview.body%'")
    .get() as { hash: string };
  const file = dir + "/objects/" + last.hash.slice(0, 2) + "/" + last.hash;
  renameSync(file, file + ".hold");
  assert.equal((await run("publish")).code, 1);
  const one = (sql: string) => db.prepare(sql).first();
  assert.equal((await one("SELECT root_hash FROM server_state"))?.root_hash, null);
  const registered = await one("SELECT content_hash,touched_at FROM assets LIMIT 1");
  assert(registered);
  renameSync(file + ".hold", file);
  const results = await Promise.all([run("publish"), run("publish")]);
  assert(
    results.some((x) => x.code === 0),
    JSON.stringify(results),
  );
  assert(
    results.every((x) => !x.code || x.err.includes("409")),
    JSON.stringify(results),
  );
  assert.deepEqual(
    await db
      .prepare("SELECT content_hash,touched_at FROM assets WHERE content_hash=?")
      .bind(registered.content_hash)
      .first(),
    registered,
  );
  assert.equal(await db.prepare("SELECT * FROM assets WHERE content_hash=?").bind(f.omitted).first(), null);
  assert.equal(
    (await one("SELECT audio_hash FROM chapters WHERE book_slug='one' AND file_type='markdown'"))?.audio_hash,
    f.audio,
  );
  const before = await one("SELECT root_hash,content_epoch FROM server_state");
  await db.prepare("INSERT INTO settings VALUES ('font','large',123)").run();
  await ok("publish");
  assert.deepEqual(await one("SELECT root_hash,content_epoch FROM server_state"), before);
  assert.equal((await one("SELECT value FROM settings"))?.value, "large");
  // Force a page boundary and change an earlier row between collections.
  await db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<251)
    INSERT INTO progress(path,scroll,updated_at) SELECT 'p'||i,0.125,i FROM n`,
    )
    .run();
  let changes = 0,
    shift = false;
  const changing = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (shift && url.pathname === "/internal/backup/progress" && url.searchParams.get("offset") === "250") {
        shift = false;
        await db.prepare("INSERT INTO progress(path,scroll,updated_at) VALUES ('a',0.25,123)").run();
      }
      if (url.pathname === "/internal/backup/usage_day") {
        if (++changes <= 3) await db.prepare("UPDATE settings SET value=?").bind(String(changes)).run();
        else if (changes === 4) await db.prepare("UPDATE settings SET value='changed'").run();
      }
      return fetch(address + url.pathname + url.search, {
        headers: { authorization: req.headers.get("authorization")! },
      });
    },
  });
  try {
    configure(changing.url.origin);
    const incomplete = dir + "/incomplete.db";
    assert.match((await run("backup", incomplete)).err, /settings changed/);
    assert(!existsSync(incomplete));
    assert.equal(changes, 3);
    const retry = dir + "/retry.db";
    await ok("backup", retry);
    assert.equal(changes, 5);
    await ok("verify", retry);
    shift = true;
    await ok("backup", dir + "/shift.db");
    assert.equal(changes, 7);
    await ok("verify", dir + "/shift.db");
  } finally {
    changing.stop(true);
    configure(address);
  }
  const copy = dir + "/copy.db";
  await ok("backup", copy);
  await ok("verify", copy);
  const restored = new Database(copy, { readonly: true });
  assert.deepEqual(restored.query("SELECT value FROM settings").get(), { value: "changed" });
  assert.deepEqual(restored.query("SELECT count(*) AS n FROM progress WHERE scroll=0.125").get(), { n: 251 });
  restored.close();
  writeFileSync(dir + "/corrupt.db", "not a database");
  assert.equal((await run("verify", dir + "/corrupt.db")).code, 1);
  const port = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const home = port.url.origin;
  port.stop(true);
  const start = (tts?: string) =>
    Bun.spawn([bin, "--port", new URL(home).port], {
      cwd: dir,
      env: { ...env, LIVEVIEW_EDGE_TTS_CMD: tts },
      stdout: "ignore",
      stderr: "inherit",
    });
  // Compare with the real Rust reader, leaving out disabled audio.
  renameSync(config, config + ".hold");
  server = start();
  await until(async () =>
    fetch(home + "/api/root").then(
      (r) => r.ok,
      () => false,
    ),
  );
  renameSync(config + ".hold", config);
  const clean = JSON.parse(await ok("compare", "--home", home, dir + "/baseline.json"));
  assert.deepEqual(clean.differences, []);
  await db.prepare("UPDATE server_state SET content_epoch=content_epoch+1,deployed_at=deployed_at+1").run();
  await db.prepare("UPDATE books SET label='planted' WHERE slug='one'").run();
  const compare = ["compare", "--home", home, dir + "/compare.json"];
  assert.equal(JSON.parse(await ok(...compare, "--limit", "1")).next, 1);
  const result = JSON.parse(await ok(...compare));
  assert(result.complete);
  assert.equal(result.differences.length, 1);
  assert.equal(result.differences[0].remote.url, "/api/books");
  assert.deepEqual(result.differences[0].status, [200, 200]);
  server.kill();
  await server.exited;
  // Claim a real job, then replace its lease while the adapter is running.
  const script = JSON.stringify({ v: 1, texts: ["hello"] }),
    hash = digest(script);
  mkdirSync(dir + "/scripts/" + hash.slice(0, 2), { recursive: true });
  writeFileSync(dir + "/scripts/" + hash.slice(0, 2) + "/" + hash, script);
  source.run(
    "UPDATE chapters SET speech_hash=?,audio_hash=NULL,marks_hash=NULL WHERE book_slug='one' AND file_type='markdown'",
    [hash],
  );
  await db
    .prepare(
      "UPDATE chapters SET speech_hash=?,audio_hash=NULL,marks_hash=NULL WHERE book_slug='one' AND file_type='markdown'",
    )
    .bind(hash)
    .run();
  source.run("UPDATE books SET audio_on=0");
  source.close();
  const cmd = dir + "/adapter";
  writeFileSync(cmd, "#!/bin/sh\ntouch " + dir + "/started\nsleep 1\nexit 1\n", { mode: 0o700 });
  server = start(cmd);
  await until(async () => existsSync(dir + "/started"));
  await db.prepare("UPDATE speech_jobs SET lease_token='new-owner'").run();
  await Bun.sleep(3800);
  assert.equal((await one("SELECT lease_token FROM speech_jobs"))?.lease_token, "new-owner");
  server.kill();
  await server.exited;
  // Recover the expired job with a local adapter that generates silent MP3.
  await db.prepare("UPDATE speech_jobs SET lease_until=0").run();
  writeFileSync(cmd, '#!/bin/sh\nexec ffmpeg -v error -f lavfi -i anullsrc=r=24000:cl=mono -t 0.5 -y "$6"\n');
  server = start(cmd);
  await until(
    async () =>
      !!(await one("SELECT audio_hash FROM chapters WHERE book_slug='one' AND file_type='markdown'"))
        ?.audio_hash,
  );
  assert.equal((await one("SELECT audio_on FROM books WHERE slug='one'"))?.audio_on, 1);
  assert.equal((await one("SELECT count(*) AS n FROM speech_jobs"))?.n, 0);
  // Wake the idle socket at the daily cap. Automatic work waits, while
  // asking for the chapter explicitly promotes it and starts speech.
  const headers = { authorization: "Bearer " + secret, "content-type": "application/json" };
  const toggle = async (on: boolean) =>
    assert.equal(
      (
        await fetch(address + "/api/audio/one", {
          headers,
          method: "PUT",
          body: JSON.stringify({ on }),
        })
      ).status,
      204,
    );
  await toggle(false);
  await db.prepare("UPDATE chapters SET audio_hash=NULL,marks_hash=NULL WHERE book_slug='one'").run();
  await db.prepare("UPDATE usage_day SET requests=500 WHERE day<0").run();
  const audio = () => fetch(address + "/api/audio?path=one/a.md&rendition=text&lang=en", { headers });
  assert.equal((await audio()).status, 404);
  await toggle(true);
  await Bun.sleep(300);
  assert.deepEqual(await one("SELECT automatic,status FROM speech_jobs"), { automatic: 1, status: "queued" });
  assert.equal((await audio()).status, 503);
  await until(
    async () =>
      !!(await one("SELECT audio_hash FROM chapters WHERE book_slug='one' AND file_type='markdown'"))
        ?.audio_hash,
  );
  assert.equal((await one("SELECT requests FROM usage_day WHERE day<0"))?.requests, 500);
  server.kill();
  await server.exited;
  const saver = local({ HAWK: secret });
  try {
    const other = await saver.getD1Database("DB");
    await schema(other);
    await other.prepare("UPDATE server_state SET mode='saver'").run();
    configure((await saver.ready).origin);
    assert.match((await run("publish")).err, /503 .*saver, Retry-After [1-9]/);
    mkdirSync(dir + "/corpus");
    writeFileSync(dir + "/corpus/new.md", "# Still local\n");
    const sync = Bun.spawn([bin, "sync", "--no-audio"], { cwd: dir, env, stdout: "pipe", stderr: "pipe" });
    assert.equal(await sync.exited, 0, await sync.stderr.text());
    rmSync(dir + "/remote-status.json", { force: true });
    server = start();
    await until(async () => existsSync(dir + "/remote-status.json"));
    const status = JSON.parse(await ok("status"));
    assert.match(status.error, /503 .*saver/);
    assert(status.retry_seconds >= 30);
    const local = await fetch(home + "/api/books");
    assert.equal(((await local.json()) as { slug: string }[])[0]?.slug, "test");
    assert.equal((await other.prepare("SELECT root_hash FROM server_state").first())?.root_hash, null);
    server.kill();
    await server.exited;
  } finally {
    await saver.dispose();
  }
  console.log("remote integration passed");
} finally {
  if (server) {
    server.kill();
    await server.exited;
  }
  await mf.dispose();
  rmSync(dir, { recursive: true, force: true });
}

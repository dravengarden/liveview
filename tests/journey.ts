// The Worker starts from a real home snapshot. After that, only the home
// publisher, a reader and the speech worker can change its contents.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { local } from "../worker/local.ts";
import { load } from "../worker/import.ts";
import { hash, random } from "../worker/src/cardea.ts";
import { now, digest } from "../worker/src/store.ts";
const dir = mkdtempSync(resolve(tmpdir(), "lv-journey-"));
const bin = resolve(process.env.CARGO_TARGET_DIR ?? "../target", "release/liveview");
const prefix = random(12),
  credential = prefix + random(20),
  session = prefix + random(20);
const mf = local({ HAWK: credential, ALLOWED_SUBJECTS: ["reader"], SPEECH_ENGINE: 1 });
const env = { PATH: process.env.PATH, LIVEVIEW_STORE_DIR: dir };
const config = dir + "/liveview.toml";
let server: ReturnType<typeof Bun.spawn> | undefined;
async function run(...args: string[]) {
  const proc = Bun.spawn([bin, ...args], { cwd: dir, env, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([proc.exited, proc.stdout.text(), proc.stderr.text()]);
  assert.equal(code, 0, err);
  return out;
}
async function until(stage: string, check: () => Promise<boolean>) {
  for (let i = 0; i < 250; i++) {
    if (await check()) return;
    await Bun.sleep(100);
  }
  throw Error("timeout waiting for " + stage);
}
try {
  const address = (await mf.ready).origin;
  const headers = { authorization: "Bearer " + session, ["x-lv-" + prefix.toLowerCase()]: "1" };
  const reader = (path: string) => fetch(address + path, { headers });
  const root = async () => ((await (await reader("/api/root?body=2")).json()) as { root: string }).root;
  const port = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const home = port.url.origin;
  port.stop(true);
  const start = (adapter?: string) =>
    Bun.spawn([bin, "--port", new URL(home).port], {
      cwd: dir,
      env: { ...env, LIVEVIEW_EDGE_TTS_CMD: adapter },
      stdout: "ignore",
      stderr: "ignore",
    });
  writeFileSync(dir + "/credential", credential, { mode: 0o600 });
  writeFileSync(
    config,
    '[[book]]\nlabel="Journey"\nsource="corpus"\n[server.remote]\naddress="' +
      address +
      '"\ncredential_file="' +
      dir +
      '/credential"\n',
  );
  mkdirSync(dir + "/corpus");
  const sync = async (text: string) => {
    writeFileSync(dir + "/corpus/chapter.md", "# Chapter\n\n" + text + "\n");
    await run("sync", "--no-audio");
  };
  await sync("Original words.");
  const auth = dir + "/auth.db";
  const a = new Database(auth);
  a.exec(await Bun.file("../src/auth/schema.sql").text());
  a.run("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)", [
    "id",
    await hash(session),
    "reader",
    "app",
    "req",
    "receipt",
    now(),
    now(),
    now() + 3600,
    now() + 3600,
    null,
  ]);
  a.close();
  await load(mf, dir, { auth });
  const initial = await root();
  const db = await mf.getD1Database("DB");
  const chapter = await db
    .prepare("SELECT book_slug,rel_path,rendition,lang FROM chapters WHERE file_type='markdown'")
    .first<{ book_slug: string; rel_path: string; lang: string; rendition: string }>();
  assert.ok(chapter);
  const path =
    "?" +
    new URLSearchParams({
      path: chapter.book_slug + "/" + chapter.rel_path,
      rendition: chapter.rendition,
      lang: chapter.lang,
    });
  const text = async () => (await reader("/api/file" + path)).text();
  assert.match(await text(), /Original words/);
  await sync("Changed words for speech.");
  server = start();
  await until("publication", async () => existsSync(dir + "/remote-status.json"));
  const status = await Bun.file(dir + "/remote-status.json").json();
  assert.equal(status.error, null);
  const published = await root();
  assert.notEqual(published, initial);
  assert.match(await text(), /Changed words/);
  const dag = async () =>
    (await reader("/api/dag?body=2")).json() as Promise<{
      root: string;
      resources: { kind: string; hash: string }[];
    }>;
  assert.equal((await dag()).root, published);
  const sound = () => reader("/api/audio" + path);
  assert.equal((await sound()).status, 503);
  assert.equal(await db.prepare("SELECT automatic FROM speech_jobs").first("automatic"), 0);
  server.kill();
  await server.exited;
  const adapter = dir + "/voice";
  writeFileSync(
    adapter,
    '#!/bin/sh\nwhile [ ! -e "' +
      dir +
      '/speak" ]; do sleep 0.05; done\nexec ffmpeg -v error -f lavfi -i anullsrc=r=24000:cl=mono -t 0.5 -y "$6"\n',
    { mode: 0o700 },
  );
  server = start(adapter);
  try {
    await until(
      "Rust speech claim",
      async () => (await db.prepare("SELECT status FROM speech_jobs").first("status")) === "running",
    );
  } finally {
    writeFileSync(dir + "/speak", "");
  }
  await until(
    "the recording",
    async () =>
      !!(await db.prepare("SELECT audio_hash FROM chapters WHERE file_type='markdown'").first("audio_hash")),
  );
  await until("immediate publication", async () => (await root()) !== published);
  const ready = await root();
  assert.notEqual(ready, published);
  const current = await dag();
  assert.equal(current.root, ready);
  const recording = await sound();
  assert.equal(recording.status, 200);
  const bytes = await recording.bytes();
  assert.equal(Buffer.from(bytes.slice(0, 4)).toString(), "caff");
  assert.equal(current.resources.find((x) => x.kind === "audio")?.hash, digest(bytes));
  assert.match(await text(), /Changed words/);
  const remote = (...args: string[]) => run("--config", config, "remote", ...args);
  const backup = dir + "/backup.db";
  await remote("backup", backup);
  assert.match(await remote("verify", backup), /verified 13 shared tables/);
  const copy = new Database(backup, { readonly: true });
  assert.equal(
    copy.query("SELECT audio_hash FROM chapters WHERE file_type='markdown'").values()[0]?.[0],
    digest(bytes),
  );
  copy.close();
  await until("home speech", async () =>
    (
      (await fetch(home + "/api/dag?body=2").then((r) => r.json())) as { resources: { kind: string }[] }
    ).resources.some((item: { kind: string }) => item.kind === "audio"),
  );
  const comparison = JSON.parse(await remote("compare", "--home", home, dir + "/compare.json"));
  assert.equal(comparison.complete, true);
  assert.equal(comparison.differences.length, 0);
  console.log(
    "Imported reader, changed publication, requested Rust speech, verified backup and comparison passed",
  );
} finally {
  writeFileSync(dir + "/speak", "");
  if (server) {
    server.kill();
    await server.exited;
  }
  await mf.dispose();
  rmSync(dir, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { local } from "../local.ts";
import { fixture } from "./fixture.ts";
import { load } from "../import.ts";
import { random } from "../src/cardea.ts";

type Book = {
  chapters: { id: string; default_voice: string; effective: { default_voice: string } }[];
  installed_voices: string[];
};
export async function voices() {
  const dir = mkdtempSync(resolve(tmpdir(), "lv-voices-"));
  const HAWK = random(32);
  const mf = local({ HAWK });
  let server: ReturnType<typeof Bun.spawn> | undefined;
  try {
    await fixture(dir);
    const db = new Database(dir + "/liveview.db");
    db.exec(`
    UPDATE books SET audio_on=0;
    UPDATE chapters SET speech_hash=NULL;
    INSERT INTO renditions VALUES('one','audio','Listen','zh','zh-CN-XiaoxiaoNeural',0,1);
    INSERT INTO editions(book_slug,rendition,lang,label,ord) VALUES('one','audio','zh','Chinese',1),('one','text','zh','Chinese',2);
    INSERT INTO chapters(book_slug,rendition,lang,rel_path,file_type,content_hash)
    VALUES('one','audio','zh','00-introduction.spoken.md','markdown','audio'),
    ('one','text','zh','00-introduction.md','markdown','zh'),
    ('one','text','en','00-introduction.md','markdown','intro');`);
    db.close();
    await load(mf, dir);
    const remote = (await mf.ready).origin,
      headers = { authorization: "Bearer " + HAWK };
    const get = (path: string) => fetch(remote + path, { headers });
    const speech = async (slug: string) => (await (await get("/api/speech/" + slug)).json()) as Book;
    const before = await get("/api/dag?body=2");
    assert.equal(before.status, 200);
    await before.arrayBuffer();
    assert.deepEqual((await speech("one")).installed_voices, []);
    const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const home = listener.url.origin;
    listener.stop(true);
    writeFileSync(dir + "/credential", HAWK, { mode: 0o600 });
    writeFileSync(
      dir + "/liveview.toml",
      '[[book]]\nlabel="Test"\nsource="corpus"\n[server.remote]\naddress="' +
        remote +
        '"\ncredential_file="' +
        dir +
        '/credential"\n',
    );
    server = Bun.spawn(
      [
        resolve(process.env.CARGO_TARGET_DIR ?? "../target", "release/liveview"),
        "--port",
        new URL(home).port,
      ],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          LIVEVIEW_STORE_DIR: dir,
          LIVEVIEW_TTS_VOICE: "en-US-GuyNeural",
          LIVEVIEW_KOKORO_TTS_CMD: "false",
        },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    for (let i = 0; i < 150; i++) {
      if ((await speech("one")).installed_voices.length === 2) break;
      await Bun.sleep(50);
    }
    const book = await speech("one");
    assert.deepEqual(book.installed_voices, ["kokoro:af_heart", "kokoro:af_bella"]);
    assert.deepEqual(book, await (await fetch(home + "/api/speech/one")).json());
    assert.deepEqual(
      book.chapters.map((c) => c.id),
      [
        "text/en/00-introduction.md",
        "text/en/a.md",
        "text/zh/00-introduction.md",
        "audio/zh/00-introduction.spoken.md",
      ],
    );
    for (const c of book.chapters) {
      assert.equal(
        c.default_voice,
        c.id.startsWith("text/en/") ? "en-US-EmmaMultilingualNeural" : "zh-CN-XiaoxiaoNeural",
      );
      assert.equal(c.effective.default_voice, c.default_voice);
    }
    assert.equal((await speech("two")).chapters[0]?.default_voice, "en-US-GuyNeural");
    assert.deepEqual(await speech("two"), await (await fetch(home + "/api/speech/two")).json());
    server.kill();
    await server.exited;
    await mf.unsafeEvictDurableObject("liveview-production", "LiveHub", {
      name: "live",
      webSockets: "hibernate",
    });
    assert.deepEqual(await speech("one"), book);
    const after = await get("/api/dag?body=2");
    assert.notEqual(after.headers.get("etag"), before.headers.get("etag"));
    await after.arrayBuffer();
    const lists = (await (await get("/api/pack")).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(JSON.parse(line).body));
    assert.ok(lists.some((v) => v.chapters?.length === 4));
    assert.deepEqual(
      lists.find((v) => v.chapters?.length === 4),
      book,
    );
    console.log("Mixed rendition order, language defaults and last connected Rust voices passed");
  } finally {
    if (server) {
      server.kill();
      await server.exited;
    }
    await mf.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

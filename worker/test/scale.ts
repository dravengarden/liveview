import { plans } from "./plans.ts";
import assert from "node:assert/strict";
import { local } from "../local.ts";
import { schema } from "../import.ts";
import { random } from "../src/cardea.ts";
export async function scale() {
  const HAWK = random(32);
  const mf = local({ HAWK });
  try {
    const db = await mf.getD1Database("DB");
    await schema(db);
    await db.batch([
      db.prepare("UPDATE server_state SET root_hash=?1").bind("d".repeat(64)),
      db.prepare(
        "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<159) INSERT INTO books(slug,label,default_rendition) SELECT 'book-'||x,'Book '||x,'text' FROM n",
      ),
      db.prepare("INSERT INTO renditions SELECT slug,'text','Read','en',NULL,1,1 FROM books"),
      db.prepare(
        "INSERT INTO editions(book_slug,rendition,lang,label,ord) SELECT slug,'text','en','English',1 FROM books",
      ),
      db
        .prepare("INSERT INTO assets(content_hash,mime,size) VALUES(?1,'application/json',1200)")
        .bind("a".repeat(64)),
      db
        .prepare(
          "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<40) INSERT INTO chapters(book_slug,rendition,lang,rel_path,file_type,content_hash,body_version,resources,html_bytes,speech_hash,audio_hash,marks_hash) SELECT b.slug,'text','en','part/a-long-path/chapter-'||x||'.md','markdown',?1,2,json_object('body',?1,'blocks',?1),35000,?1,?1,?1 FROM books b CROSS JOIN n",
        )
        .bind("a".repeat(64)),
    ]);
    await plans(db);
    const base = (await mf.ready).origin,
      headers = { authorization: "Bearer " + HAWK };
    const get = (path: string) => fetch(base + path, { headers });
    const pair = await Promise.all([get("/api/dag?body=2"), get("/api/dag?body=2")]);
    assert.equal(pair.filter((r) => JSON.parse(r.headers.get("x-measured")!).r2_writes === 1).length, 1);
    const cold = pair.find((r) => r.status === 200)!;
    const other = pair.find((r) => r !== cold)!;
    assert.ok([503, 200].includes(other.status));
    await other.arrayBuffer();
    for (const path of ["/api/dag?body=2", "/api/pack"]) {
      const res = path.includes("dag") ? cold : await get(path);
      assert.equal(res.status, 200);
      const stats = JSON.parse(res.headers.get("x-measured")!);
      assert.ok(stats.rows_read <= (path.includes("dag") ? 8000 : 2));
      assert.equal(stats.r2_writes, path.includes("dag") ? 1 : 0);
      assert.ok((await res.bytes()).length > 1000000);
      console.log(path.includes("dag") ? "Cold DAG" : "Cold lists", stats.rows_read, "D1 rows read");
    }
    const old = cold.headers.get("etag")!;
    await mf.unsafeEvictDurableObject("liveview-production", "LiveHub", {
      name: "live",
      webSockets: "hibernate",
    });
    for (let i = 0; i < 4; i++) {
      await db.prepare("UPDATE server_state SET content_epoch=content_epoch+1").run();
      for (const path of ["/api/root?body=2", "/api/dag?body=2", "/api/sizes?body=2", "/api/pack"]) {
        const res = await get(path);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("etag"), path === "/api/pack" ? old.replace(".v2", "") : old);
        assert.equal(JSON.parse(res.headers.get("x-measured")!).r2_writes, 0);
        if (path.includes("body"))
          assert.equal(((await res.json()) as { root: string }).root, JSON.parse(old));
        else await res.arrayBuffer();
      }
    }
    const ns = await mf.getDurableObjectNamespace("HUB");
    const hub = ns.get(ns.idFromName("live"));
    const family = JSON.stringify(["d".repeat(64), 0, 0]);
    const select = async (t: number) =>
      (
        await hub.fetch("https://hub.invalid/select", {
          method: "POST",
          headers: { "test-clock": String(t) },
          body: JSON.stringify({ family, root: "d".repeat(64) + ".4", docs: null }),
        })
      ).json() as Promise<{ at: number; root: string }>;
    const last = await select(0);
    assert.equal((await select(last.at + 59)).root, last.root);
    assert.equal((await select(last.at + 60)).root, last.root + ".4");
    assert.equal((await select(last.at + 61)).root, last.root);
    await db.prepare("UPDATE server_state SET root_hash=?1").bind("e".repeat(64)).run();
    assert.notEqual((await get("/api/root?body=2")).headers.get("etag"), old);
    // The historical fixture reuses one hash. Also bound a dense library with
    // unique audio, marks, body and blocks for every chapter.
    await db.batch([
      db.prepare(
        "UPDATE chapters SET audio_hash=lower(hex(randomblob(32))),marks_hash=lower(hex(randomblob(32))),resources=json_object('body',lower(hex(randomblob(32))),'blocks',lower(hex(randomblob(32))))",
      ),
      db.prepare(
        "INSERT INTO assets(content_hash,mime,size) SELECT value,'application/json',1200 FROM chapters,json_each(resources) UNION ALL SELECT audio_hash,'audio/mpeg',1000 FROM chapters UNION ALL SELECT marks_hash,'application/json',800 FROM chapters",
      ),
    ]);
    const distinct = await get("/api/pack");
    assert.equal(distinct.status, 200);
    const counts = JSON.parse(distinct.headers.get("x-measured")!);
    assert.equal(counts.r2_writes, 1);
    assert.ok((counts.rows_read + 1) * 300 < 50000000);
    console.log("Distinct assets, lists first", counts.rows_read, "D1 rows read");
    await distinct.arrayBuffer();
  } finally {
    await mf.dispose();
  }
}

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
    for (const path of ["/api/dag?body=2", "/api/pack"]) {
      const res = await fetch((await mf.ready).origin + path, {
        headers: { authorization: "Bearer " + HAWK },
      });
      assert.equal(res.status, 200);
      const stats = JSON.parse(res.headers.get("x-measured")!);
      assert.equal(stats.r2_writes, 1);
      assert.ok((await res.bytes()).length > 1000000);
      console.log(path.includes("dag") ? "Cold DAG" : "Cold lists", stats.rows_read, "D1 rows read");
    }
  } finally {
    await mf.dispose();
  }
}

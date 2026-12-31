import { Database } from "bun:sqlite";
import { gunzipSync, gzipSync } from "fflate";
import { join } from "node:path";
import type { Miniflare } from "miniflare";
import { local } from "./local.ts";
import { keys } from "./src/internal.ts";
import { digest, type Row } from "./src/store.ts";

type D1 = Awaited<ReturnType<Miniflare["getD1Database"]>>;
export async function schema(db: D1, auth = false) {
  const table = auth ? "sessions" : "server_state";
  if (await db.prepare("SELECT name FROM sqlite_master WHERE name=?1").bind(table).first()) return;
  const sql = await Bun.file(auth ? "../src/auth/schema.sql" : "../src/store/sql/schema.sql").text();
  await db.batch(
    sql
      .replace(/--.*$/gm, "")
      .split(";")
      .map((x) => x.trim())
      .filter(Boolean)
      .map((stmt) => db.prepare(stmt)),
  );
}
export function snapshot(directory: string) {
  const original = new Database(join(directory, "liveview.db"), { readonly: true });
  try {
    if (
      original.query("PRAGMA user_version").values()[0]?.[0] !== 2 ||
      original.query("PRAGMA integrity_check").values()[0]?.[0] !== "ok"
    )
      throw Error("invalid SQLite snapshot");
    // SQLite cannot reopen a WAL image in memory. Change only the journal
    // format bytes of the serialized snapshot, as specified by sqlite3_deserialize.
    const image = original.serialize();
    image[18] = image[19] = 1;
    const db = Database.deserialize(image);
    db.exec(`
 UPDATE server_state SET content_epoch=content_epoch+1,publish_token=NULL,publish_until=0,batch_ok=0;
 DELETE FROM speech_jobs WHERE book_slug IN (SELECT slug FROM books WHERE audio_on=0);
 UPDATE chapters SET audio_hash=NULL,audio_voice=NULL,marks_hash=NULL,audio_speech_hash=NULL,
 resources=CASE WHEN body_version=2 THEN (SELECT json_group_object(key,value) FROM json_each(resources) WHERE key NOT LIKE 'recording:%') ELSE resources END
 WHERE book_slug IN (SELECT slug FROM books WHERE audio_on=0);
 CREATE TEMP TABLE wanted(hash TEXT PRIMARY KEY);
 INSERT OR IGNORE INTO wanted SELECT value FROM chapters,json_each(json_array(body_hash,asset_hash,audio_hash,marks_hash));
 INSERT OR IGNORE INTO wanted SELECT value FROM chapters,json_each(resources);
 INSERT OR IGNORE INTO wanted SELECT value FROM books,json_each(json_array(cover_hash,backdrop_hash,card_backdrop_hash,pack_hash));
 INSERT OR IGNORE INTO wanted SELECT value FROM speech_jobs,json_each(json_array(audio_hash,marks_hash));
 INSERT OR IGNORE INTO wanted SELECT value FROM server_state,json_each(json_array(tree_text_hash,tree_audio_hash));
 DELETE FROM assets WHERE content_hash NOT IN (SELECT hash FROM wanted WHERE hash IS NOT NULL);`);
    if (
      db
        .query(
          "SELECT hash FROM wanted WHERE hash NOT IN (SELECT content_hash FROM assets WHERE condemned_at IS NULL)",
        )
        .get()
    )
      throw Error("unregistered object");
    return db;
  } finally {
    original.close();
  }
}
async function copyTable(source: Database, db: D1, name: string, order: string) {
  const cols = source
    .query<{ name: string }, []>("PRAGMA table_info(" + name + ")")
    .all()
    .map((x) => x.name);
  const query = "SELECT " + cols.join(",") + " FROM " + name + " ORDER BY " + order;
  const all = source.query<Row, []>(query).all();
  const insert =
    "INSERT INTO " +
    name +
    "(" +
    cols.join(",") +
    ") SELECT " +
    cols.map((_, i) => "value ->> " + i).join(",") +
    " FROM json_each(?1) WHERE true ON CONFLICT DO UPDATE SET " +
    cols.map((c) => c + "=excluded." + c).join(",");
  let buffer: string[] = [],
    size = 0;
  async function flush() {
    if (buffer.length) await db.batch([db.prepare(insert).bind("[" + buffer.join(",") + "]")]);
    buffer = [];
    size = 0;
  }
  for (const row of all) {
    const line = JSON.stringify(cols.map((c) => row[c]));
    const n = Buffer.byteLength(line) + 1;
    if (n > 1499999) throw Error("row too large");
    if (n + size > 1499999 || buffer.length >= 500) await flush();
    buffer.push(line);
    size += n;
  }
  await flush();
  const remote: Row[] = [];
  for (let offset = 0; offset <= all.length; offset += 250) {
    const page = await db
      .prepare(query + " LIMIT 250 OFFSET ?1")
      .bind(offset)
      .all<Row>();
    remote.push(...page.results);
  }
  const checksum = (rows: Row[]) => digest(JSON.stringify(rows.map((r) => cols.map((c) => r[c]))));
  if (all.length !== remote.length || checksum(all) !== checksum(remote))
    throw Error("table mismatch: " + name);
}
export async function load(
  mf: Miniflare,
  directory: string,
  opts: { stopAfter?: number; auth?: string } = {},
) {
  const source = snapshot(directory);
  try {
    const bucket = await mf.getR2Bucket("OBJECTS"),
      db = await mf.getD1Database("DB");
    const durations: Record<string, number> = {};
    let uploads = 0,
      skipped = 0;
    for (const { content_hash: key, mime, size } of source
      .query<
        { content_hash: string; mime: string; size: number },
        []
      >("SELECT * FROM assets ORDER BY content_hash")
      .all()) {
      if (!/^[a-f0-9]{64}$/.test(key)) throw Error("invalid object name");
      let data: Uint8Array = await Bun.file(join(directory, "objects", key.slice(0, 2), key)).bytes();
      if (
        data.length !== size ||
        digest(mime.startsWith("application/vnd.liveview.body+gzip") ? gunzipSync(data) : data) !== key
      )
        throw Error("object mismatch");
      let target = key;
      // Legacy packs may carry marks for an off book. Remove those lines too.
      if (
        mime === "application/vnd.liveview.pack+gzip" &&
        source.query("SELECT 1 FROM books WHERE pack_hash=?1 AND audio_on=0").get(key)
      ) {
        const lines = new TextDecoder().decode(gunzipSync(data)).split("\n");
        const kept = lines.filter((l) => !l || JSON.parse(l).kind !== "marks");
        if (kept.length !== lines.length) {
          data = gzipSync(new TextEncoder().encode(kept.join("\n")), { mtime: 0 });
          target = digest(data);
          source.run("UPDATE books SET pack_hash=?1 WHERE pack_hash=?2 AND audio_on=0", [target, key]);
          source.run("INSERT OR IGNORE INTO assets VALUES (?1,?2,?3,0,NULL)", [target, mime, data.length]);
          if (!source.query("SELECT 1 FROM books WHERE pack_hash=?1").get(key))
            source.run("DELETE FROM assets WHERE content_hash=?1", [key]);
          else
            await bucket.put(key, await Bun.file(join(directory, "objects", key.slice(0, 2), key)).bytes(), {
              httpMetadata: { contentType: mime },
            });
        }
      }
      if (mime === "application/json") {
        const marks = JSON.parse(new TextDecoder().decode(data));
        if (Array.isArray(marks) && marks.at(-1)?.end_ms > 0) durations[target] = marks.at(-1).end_ms / 1000;
      }
      const prior = await bucket.head(target);
      if (prior?.size === data.length && prior.customMetadata?.verified === target) {
        skipped++;
        continue;
      }
      await bucket.put(target, data, {
        httpMetadata: { contentType: mime },
        customMetadata: { verified: target },
      });
      if (++uploads === opts.stopAfter) throw Error("interrupted");
    }
    await bucket.put("derived/marks", JSON.stringify(durations));
    await schema(db);
    for (const [table, order] of Object.entries(keys)) await copyTable(source, db, table, order);
    const auth = await mf.getD1Database("AUTH");
    await schema(auth, true);
    if (opts.auth) {
      const old = new Database(opts.auth, { readonly: true });
      try {
        await copyTable(old, auth, "known_browsers", "marker_hash");
        await copyTable(old, auth, "sessions", "id");
      } finally {
        old.close();
      }
    }
    return { uploads, skipped };
  } finally {
    source.close();
  }
}
if (import.meta.main) {
  const directory = process.argv[2];
  if (!directory) throw Error("Expected a directory containing a read-only SQLite copy and objects");
  const mf = local({}, ".local/state");
  try {
    console.log(await load(mf, directory, process.argv[3] ? { auth: process.argv[3] } : {}));
  } catch {
    console.error("Local import failed. Check the copy, objects and target state.");
    process.exitCode = 1;
  } finally {
    await mf.dispose();
  }
}

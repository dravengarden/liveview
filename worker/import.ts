import { Cloud, environment } from "./remote.ts";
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
type Sql = (auth: boolean, sql: string, params?: string[]) => Promise<Row[]>;
const marker = "import/snapshot";
const pageSize = 250;
function table(source: Database, name: string, order: string, auth: boolean) {
  const cols = source
    .query<{ name: string }, []>("PRAGMA table_info(" + name + ")")
    .all()
    .map((x) => x.name);
  if (!cols.length || cols.some((c) => !/^[a-z_][a-z0-9_]*$/.test(c))) throw Error("invalid columns");
  const select = "SELECT " + cols.join(",") + " FROM " + name + " ORDER BY " + order;
  const rows = source.query<Row, []>(select).all();
  const line = (r: Row) => JSON.stringify(cols.map((c) => r[c]));
  const checksum = (rs: Row[]) => digest("[" + rs.map(line).join(",") + "]");
  const insert =
    "INSERT INTO " +
    name +
    "(" +
    cols.join(",") +
    ") SELECT " +
    cols.map((_, i) => "value ->> " + i).join(",") +
    " FROM json_each(?1) WHERE true ON CONFLICT DO UPDATE SET " +
    cols.map((c) => c + "=excluded." + c).join(",");
  const chunks: string[] = [];
  let parts: string[] = [],
    size = 0;
  function flush() {
    if (parts.length) chunks.push("[" + parts.join(",") + "]");
    parts = [];
    size = 0;
  }
  for (const row of rows) {
    const item = line(row),
      n = Buffer.byteLength(item) + 1;
    if (n > 1499999) throw Error("row too large");
    if (size + n > 1499999 || parts.length >= 500) flush();
    parts.push(item);
    size += n;
  }
  flush();
  const hash = checksum(rows);
  async function read(sql: Sql) {
    const out: Row[] = [];
    for (let offset = 0; offset <= rows.length; offset += pageSize) {
      const page = await sql(auth, select + " LIMIT " + pageSize + " OFFSET ?1", [String(offset)]);
      out.push(...page);
      if (page.length < pageSize) break;
    }
    return out;
  }
  return {
    name,
    auth,
    hash,
    count: rows.length,
    operations: chunks.length,
    pages: Math.floor(rows.length / pageSize) + 1,
    async check(sql: Sql, seed: Database) {
      const prior = await read(sql);
      if (prior.length === rows.length && checksum(prior) === hash) return true;
      const seeded = seed.query<Row, []>(select).all();
      if (
        checksum(prior) !== checksum(seeded) &&
        (prior.length > rows.length || checksum(prior) !== checksum(rows.slice(0, prior.length)))
      )
        throw Error("different snapshot");
      return false;
    },
    async copy(sql: Sql) {
      for (const chunk of chunks) await sql(auth, insert, [chunk]);
      const actual = await read(sql);
      if (actual.length !== rows.length || checksum(actual) !== hash) throw Error("table mismatch");
    },
  };
}
type FileEntry = { mime: string; size: number; checksum: string; bytes: () => Promise<Uint8Array> };
async function prepare(directory: string, auth?: string) {
  const source = snapshot(directory);
  const files = new Map<string, FileEntry>();
  const durations: Record<string, number> = {};
  function add(key: string, mime: string, data: Uint8Array, bytes = async () => data) {
    files.set(key, { mime, size: data.byteLength, checksum: digest(data), bytes });
  }
  try {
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
          else {
            const file = Bun.file(join(directory, "objects", key.slice(0, 2), key));
            add(key, mime, await file.bytes(), () => file.bytes());
          }
        }
      }
      if (mime === "application/json") {
        const marks = JSON.parse(new TextDecoder().decode(data));
        if (Array.isArray(marks) && marks.at(-1)?.end_ms > 0) durations[target] = marks.at(-1).end_ms / 1000;
      }
      if (target === key) {
        const file = Bun.file(join(directory, "objects", key.slice(0, 2), key));
        add(key, mime, data, () => file.bytes());
      } else add(target, mime, data);
    }
    add("derived/marks", "application/json", Buffer.from(JSON.stringify(durations)));
    const tables = Object.entries(keys).map(([name, order]) => table(source, name, order, false));
    const old = auth ? new Database(auth, { readonly: true }) : new Database(":memory:");
    try {
      if (!auth) old.exec(await Bun.file("../src/auth/schema.sql").text());
      tables.push(table(old, "known_browsers", "marker_hash", true), table(old, "sessions", "id", true));
    } finally {
      old.close();
    }
    return { tables, files };
  } finally {
    source.close();
  }
}
async function checked(file: FileEntry) {
  const bytes = await file.bytes();
  if (bytes.length !== file.size || digest(bytes) !== file.checksum) throw Error("source changed");
  return bytes;
}
type Options = { stopAfter?: number; auth?: string };
type Table = ReturnType<typeof table>;
function identity(tables: Table[], files: Map<string, FileEntry>, target: string[]) {
  return digest(
    JSON.stringify([
      target,
      tables.map((t) => [t.name, t.count, t.hash]),
      Array.from(files, ([key, f]) => [key, f.size, f.checksum]),
    ]),
  );
}
async function inspect(sql: Sql, tables: Table[]) {
  const done = new Set<string>();
  const schemas = new Map<boolean, string>();
  // Refuse a mismatched database before the first mutation to either service.
  for (const isAuth of [false, true]) {
    const ddl = await Bun.file(isAuth ? "../src/auth/schema.sql" : "../src/store/sql/schema.sql").text();
    const list =
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name";
    const prior = await sql(isAuth, list);
    if (!prior.length) {
      schemas.set(isAuth, ddl.replace(/--.*$/gm, ""));
      continue;
    }
    const seed = new Database(":memory:");
    try {
      seed.exec(ddl);
      if (
        JSON.stringify(prior.map((r) => r.name)) !==
        JSON.stringify(
          seed
            .query<Row, []>(list)
            .all()
            .map((r) => r.name),
        )
      )
        throw Error("different snapshot");
      if (
        isAuth &&
        (await sql(true, "SELECT 1 FROM sign_ins UNION ALL SELECT 1 FROM handoffs LIMIT 1")).length
      )
        throw Error("different snapshot");
      for (const item of tables.filter((t) => t.auth === isAuth))
        if (await item.check(sql, seed)) done.add(item.name);
    } finally {
      seed.close();
    }
  }
  return { done, schemas };
}
export async function load(mf: Miniflare, directory: string, opts: Options = {}) {
  const { files, tables } = await prepare(directory, opts.auth);
  const bucket = await mf.getR2Bucket("OBJECTS"),
    db = await mf.getD1Database("DB"),
    auth = await mf.getD1Database("AUTH");
  const sql: Sql = async (isAuth, statement, args = []) => {
    const stmt = (isAuth ? auth : db).prepare(statement);
    return (await (args.length ? stmt.bind(...args) : stmt).all<Row>()).results;
  };
  const fingerprint = identity(tables, files, ["local"]);
  const priorMarker = await bucket.get(marker);
  if (
    priorMarker
      ? (await priorMarker.text()) !== fingerprint
      : (await bucket.list({ limit: 1 })).objects.length > 0
  )
    throw Error("different snapshot");
  const { done } = await inspect(sql, tables);
  if (!priorMarker) await bucket.put(marker, fingerprint);
  let uploads = 0,
    skipped = 0;
  for (const [target, file] of files) {
    const prior = await bucket.head(target);
    if (prior?.size === file.size && prior.customMetadata?.verified === file.checksum) {
      skipped++;
      continue;
    }
    await bucket.put(target, await checked(file), {
      httpMetadata: { contentType: file.mime },
      customMetadata: { verified: file.checksum },
    });
    if (++uploads === opts.stopAfter) throw Error("interrupted");
  }
  await schema(db);
  await schema(auth, true);
  for (const item of [...tables.slice(1), tables[0]!]) if (!done.has(item.name)) await item.copy(sql);
  return { uploads, skipped };
}

async function pool<T>(items: T[], task: (value: T) => Promise<void>) {
  let index = 0,
    failed = false;
  const workers = Array.from({ length: 4 }, async () => {
    try {
      while (!failed && index < items.length) await task(items[index++]!);
    } catch {
      failed = true;
    }
  });
  await Promise.all(workers);
  if (failed) throw Error("object transfer interrupted");
}
export async function transfer(directory: string, opts: { auth?: string; cloud?: Cloud } = {}) {
  const { files, tables } = await prepare(directory, opts.auth);
  const counts = {
    tables: tables.length,
    rows: tables.reduce((n, t) => n + t.count, 0),
    objects: files.size,
    bytes: [...files.values()].reduce((n, f) => n + f.size, 0),
    d1SchemaChecks: 2,
    d1SchemaBatches: 2,
    d1WriteBatches: tables.reduce((n, t) => n + t.operations, 0),
    d1VerificationPages: tables.reduce((n, t) => n + t.pages, 0),
    r2Lists: 1,
    r2Puts: files.size + 1,
    r2VerificationGets: files.size + 1,
  };
  const cloud = opts.cloud;
  if (!cloud) return counts;
  const { account, content, auth, bucket } = cloud.config;
  const fingerprint = identity(tables, files, [account, content, auth, bucket]);
  const existing = await cloud.list();
  if (
    existing.size &&
    (!existing.has(marker) || new TextDecoder().decode(await cloud.read(marker)) !== fingerprint)
  )
    throw Error("different snapshot");
  for (const key of existing) if (key !== marker && !files.has(key)) throw Error("different snapshot");
  const sql = cloud.sql.bind(cloud);
  const { done, schemas } = await inspect(sql, tables);
  if (!existing.size) {
    await cloud.write(marker, Buffer.from(fingerprint), "text/plain");
    if (new TextDecoder().decode(await cloud.read(marker)) !== fingerprint) throw Error("different snapshot");
  }
  const entries = [...files.entries()];
  const verify = async ([key, file]: [string, FileEntry]) => {
    const data = await cloud.read(key);
    if (data.length !== file.size || digest(data) !== file.checksum) throw Error("verification failed");
  };
  const prior = entries.filter(([key]) => existing.has(key));
  await pool(prior, verify);
  await pool(
    entries.filter(([key]) => !existing.has(key)),
    async (entry) => {
      const [key, file] = entry;
      await cloud.write(key, await checked(file), file.mime);
      await verify(entry);
    },
  );
  for (const [isAuth, ddl] of schemas) await sql(isAuth, ddl);
  // Publish the root only after every other table has been verified.
  for (const item of [...tables.slice(1), tables[0]!]) if (!done.has(item.name)) await item.copy(sql);
  return { ...counts, uploads: files.size - prior.length, skipped: prior.length };
}
if (import.meta.main) {
  const [directory, ...args] = process.argv.slice(2);
  const remote = args.includes("--remote"),
    dry = args.includes("--dry-run");
  const auth = args.find((v) => !v.startsWith("--"));
  const options = auth ? { auth } : {};
  try {
    if (
      !directory ||
      args.some((v) => v.startsWith("--") && !["--remote", "--dry-run"].includes(v)) ||
      args.filter((v) => !v.startsWith("--")).length > 1
    )
      throw Error("invalid arguments");
    if (dry) console.log(await transfer(directory, options));
    else if (remote) console.log(await transfer(directory, { ...options, cloud: new Cloud(environment()) }));
    else {
      const mf = local({}, ".local/state");
      try {
        console.log(await load(mf, directory, options));
      } finally {
        await mf.dispose();
      }
    }
  } catch {
    console.error("Import failed. Check the copy, settings and destination snapshot.");
    process.exitCode = 1;
  }
}

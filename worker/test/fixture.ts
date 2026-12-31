import { Database } from "bun:sqlite";
import { gzipSync } from "fflate";
import { digest, utf8 } from "../src/store.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export async function fixture(path: string) {
  const db = new Database(join(path, "liveview.db"));
  db.exec("PRAGMA journal_mode=WAL");
  db.exec(await Bun.file("../src/store/sql/schema.sql").text());
  db.exec("PRAGMA user_version=2");
  function put(mime: string, value: string, compress = false) {
    const raw = utf8(value),
      data = compress ? gzipSync(raw, { mtime: 0 }) : raw;
    const key = digest(mime.includes("liveview.body") ? raw : data);
    db.run("INSERT OR IGNORE INTO assets VALUES (?1,?2,?3,0,NULL)", [key, mime, data.length]);
    mkdirSync(join(path, "objects", key.slice(0, 2)), { recursive: true });
    writeFileSync(join(path, "objects", key.slice(0, 2), key), data);
    return key;
  }
  const artwork = put("image/svg+xml", "<svg/>");
  const tree = put(
    "application/vnd.liveview.tree+gzip",
    JSON.stringify([
      {
        path: "one",
        name: "One",
        is_dir: true,
        children: [{ path: "one/a.md", name: "A", is_dir: false, children: [] }],
      },
    ]),
    true,
  );
  const empty = put("application/vnd.liveview.tree+gzip", "[]", true);
  db.run("UPDATE server_state SET root_hash=?1,tree_text_hash=?2,tree_audio_hash=?3", [
    digest("root"),
    tree,
    empty,
  ]);
  const audio = put("audio/x-caf", "0123456789abcdef");
  const omitted = put("audio/x-caf", "omitted");
  const marks = put("application/json", '[{"end_ms":1000}]');
  const doc = put(
    "application/vnd.liveview.body+gzip; version=2",
    JSON.stringify({ v: 2, html: "<p>One</p>", source: "One", blocks: [], resources: [] }),
    true,
  );
  const block = put("application/json", "[]");
  for (const slug of ["one", "two"]) {
    const h = digest(slug),
      body = put(
        "application/vnd.liveview.body+gzip",
        JSON.stringify({ v: 1, source: slug, html: "<p>" + slug + "</p>" }),
        true,
      );
    const pack = put(
      "application/vnd.liveview.pack+gzip",
      ["text", "spoken", "units", "marks"]
        .map((kind) => {
          const body = JSON.stringify(
            kind === "text"
              ? { path: slug + "/a.md", lang: "en", file_type: "markdown", content: "<p>" + slug + "</p>" }
              : kind === "spoken"
                ? { lang: "en", sentences: [slug] }
                : kind === "units"
                  ? { lang: "en", units: [{ idx: 0, kind: "prose", blk: 0, line: 1, text: slug }] }
                  : [{ end_ms: 1000 }],
          );
          return (
            JSON.stringify({
              kind,
              hash: kind === "marks" ? marks : kind === "text" ? h : h + ":" + kind,
              digest: digest(body),
              body,
            }) + "\n"
          );
        })
        .join(""),
      true,
    );
    db.run(
      "INSERT INTO books(slug,label,cover_hash,backdrop_hash,card_backdrop_hash,default_rendition,pack_hash,audio_on) VALUES (?1,?1,?2,?2,?2,'text',?3,?4)",
      [slug, artwork, pack, +(slug === "one")],
    );
    db.run("INSERT INTO renditions VALUES (?1,'text','Read','en',NULL,1,0)", [slug]);
    db.run("INSERT INTO editions(book_slug,rendition,lang,label,ord) VALUES (?1,'text','en','English',0)", [
      slug,
    ]);
    db.run(
      `INSERT INTO chapters(book_slug,rendition,lang,rel_path,file_type,content_hash,body_hash,html_bytes,audio_hash,marks_hash,speech_hash,audio_speech_hash,body_version,resources) VALUES(?1,'text','en','a.md','markdown',?2,?3,10,?4,?5,?2,?2,2,?6)`,
      [
        slug,
        h,
        body,
        slug === "one" ? audio : omitted,
        marks,
        JSON.stringify({
          body: doc,
          blocks: block,
          image: artwork,
          ...(slug === "two" ? { "recording:sound": omitted } : {}),
        }),
      ],
    );
  }
  db.run(
    "INSERT INTO chapters(book_slug,rendition,lang,rel_path,file_type,content_hash,asset_hash) VALUES('one','text','en','a.svg','image',?1,?1)",
    [artwork],
  );
  db.close();
  return { artwork, audio, omitted, doc, marks };
}

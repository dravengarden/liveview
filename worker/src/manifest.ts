import { gunzipSync, gzipSync } from "fflate";
import { bytes, cached, gzip, names, text, type Chapter } from "./content.ts";
import { chaptersSql, metadataSql } from "./projection.ts";
import type { Selection, Revision } from "./snapshot.ts";
import { homeSpeech, bookSpeech, choices, policies, type Source } from "./speech.ts";
import { digest, empty, fail, record, utf8, type Row, type Store } from "./store.ts";

const lines = "application/x-ndjson";
const headers = (root: string) => ({
  "cache-control": "private, no-cache",
  ...(root ? { etag: '"' + root + '"' } : {}),
});
export function conditional(req: Request, root: string) {
  if (
    root &&
    req.headers
      .get("if-none-match")
      ?.split(",")
      .some((t) => t.trim() === "*" || t.trim().replace(/^W\//, "").replace(/^"|"$/g, "") === root)
  )
    return empty(304, headers(root));
  return undefined;
}
const encode = (s: string) =>
  encodeURIComponent(s)
    .replaceAll("%2F", "/")
    .replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const id = (r: Chapter | Source) => [r.rendition, r.lang, r.rel_path].join("/");
const full = (r: Chapter | Source) => r.book_slug + "/" + id(r);
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (record(v))
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sorted(v[k])]),
    );
  return v;
}
const canonical = (v: unknown) => JSON.stringify(sorted(v));
const shelfQueries: [string][] = [
  ["books"],
  ["SELECT * FROM renditions ORDER BY book_slug,ord"],
  ["SELECT book_slug,rendition,lang,label FROM editions ORDER BY book_slug,rendition,ord"],
];
async function shelf(s: Store, rows?: D1Result<Row>[]) {
  const [books, renditions, editions] = rows ?? (await s.batch(shelfQueries));
  return books!.results.map((b) => {
    const rs = renditions!.results
      .filter((r) => r.book_slug === b.slug)
      .map((r) => ({
        kind: r.kind,
        label: r.label,
        default_lang: r.default_lang,
        langs: editions!.results
          .filter((e) => e.book_slug === b.slug && e.rendition === r.kind)
          .map((e) => ({ lang: e.lang, label: e.label })),
        manifest: !!r.manifest,
      }));
    const d = rs.find((r) => r.kind === b.default_rendition)!;
    return {
      label: b.label,
      slug: b.slug,
      description: b.description,
      tags: JSON.parse(String(b.tags)),
      collection: b.collection,
      author: b.author,
      cover: !!b.cover_hash,
      backdrop: !!b.backdrop_hash,
      default_rendition: b.default_rendition,
      renditions: rs.map(({ manifest, ...r }) => r),
      default_lang: d.default_lang,
      langs: d.langs,
      manifest: d.manifest,
      created_at: b.created_at,
      updated_at: b.updated_at,
    };
  });
}
type Node = { path: string; children?: Node[]; audio?: Record<string, unknown> };
async function tree(s: Store, kind: string) {
  const hash = Object.values((await s.query("tree_hash", kind))[0]!)[0];
  return hash ? text(gunzipSync(await bytes(s, String(hash)))) : "[]";
}
type Speech = ReturnType<typeof choices>;
function outline(nodes: Node[], speech: Speech, slug: string, kind: string) {
  const branch = nodes.filter((n) => n.path === slug);
  const chapters = speech.chapters.filter((c) => c.id.startsWith(kind + "/"));
  return { branch, chapters };
}
function attach(
  { branch, chapters }: ReturnType<typeof outline>,
  slug: string,
  durations: Record<string, number>,
) {
  const entries = new Map<string, Record<string, unknown>>();
  for (const chapter of chapters) {
    const [, lang, ...rest] = chapter.id.split("/");
    const path = slug + "/" + rest.join("/");
    const entry = entries.get(path) ?? Object.create(null);
    entry[lang!] = {
      ...chapter,
      voices: chapter.voices.map((v) =>
        v.marks_hash && durations[v.marks_hash] ? { ...v, seconds: durations[v.marks_hash] } : v,
      ),
    };
    entries.set(path, entry);
  }
  function visit(n: Node): Node {
    const copy = { ...n };
    if (entries.has(n.path)) copy.audio = entries.get(n.path)!;
    if (n.children) copy.children = n.children.map(visit);
    return copy;
  }
  return branch.map(visit);
}
interface Page {
  v: number;
  hash?: string;
  bytes?: number;
  url?: string;
  resources: unknown[];
  blocks?: unknown;
  recording?: Record<string, unknown>;
}
interface DocumentRow extends Chapter {
  name: string;
  hash: string;
  bytes: number;
  mime: string;
}
function documents(rows: DocumentRow[]) {
  const pages = new Map<string, Page>();
  for (const r of rows) {
    const page: Page = pages.get(full(r)) ?? { v: 2, resources: [] };
    const url = "/api/blob/" + r.hash,
      ref = { hash: r.hash, bytes: r.bytes, url: url + "?body=2" };
    if (r.name === "body") Object.assign(page, ref);
    else if (r.name === "blocks") page.blocks = ref;
    else if (r.name.startsWith("recording:")) {
      const rec = (page.recording ??= {});
      const bundle = r.name.startsWith("recording:bundle:");
      if (bundle) rec.duration_ms = Number(r.name.split(":")[2]);
      rec[bundle ? "bundle" : "sound"] = { ...ref, mime: r.mime, url };
    } else page.resources.push({ ...ref, name: r.name, mime: r.mime, url });
    pages.set(full(r), page);
  }
  return pages;
}
interface Entry extends Chapter {
  html_bytes: number;
  status: string;
  audio_mime: string;
  asset_size: number;
  marks_size: number;
}
async function book(s: Store, slug: string, v2: boolean) {
  const pages = documents(v2 ? await s.query<DocumentRow>("document_resources", slug) : []);
  const chapters = (await s.query<Entry>("manifest_chapters", slug)).map((c) => ({
    id: id(c),
    content_hash: c.content_hash,
    file_type: c.file_type,
    audio: {
      status: c.status,
      hash: c.audio_hash,
      marks_hash: c.marks_hash,
      bytes: c.audio_size,
      mime: c.audio_mime,
    },
    asset: c.asset_hash ? { hash: c.asset_hash, bytes: c.asset_size } : null,
    document: pages.get(slug + "/" + id(c)),
  }));
  return Response.json({ slug, chapters });
}
async function revision(s: Store): Promise<Revision> {
  const r = (await s.query("state"))[0]!;
  return {
    family: JSON.stringify([r.root_hash, r.deployed_at, r.policy_revision]),
    root: r.root_hash ? String(r.root_hash) + (r.content_epoch ? "." + r.content_epoch : "") : "",
    docs: null,
  };
}
function sizes(chapters: Entry[], docs: DocumentRow[], assets: Source[]) {
  const zero = () => ({ audio_bytes: 0, audio_count: 0, text_bytes: 0, text_count: 0 });
  const total = zero(),
    books = new Map<string, ReturnType<typeof zero>>();
  function entry(slug: string) {
    if (!books.has(slug)) books.set(slug, zero());
    return books.get(slug)!;
  }
  const published = new Set<string>(),
    seen = new Set<string>();
  for (const d of docs) {
    if (d.name === "blocks") continue;
    if (d.name === "body") published.add(full(d));
    for (const [k, agg] of [
      [d.hash, total],
      [d.book_slug + "/" + d.hash, entry(d.book_slug)],
    ] as const) {
      if (seen.has(k)) continue;
      seen.add(k);
      if (d.name.startsWith("recording:")) {
        agg.audio_bytes += d.bytes;
        agg.audio_count++;
      } else agg.text_bytes += d.bytes;
    }
  }
  for (const c of chapters)
    for (const agg of [entry(c.book_slug), total]) {
      if (["markdown", "html"].includes(c.file_type)) {
        agg.text_bytes += published.has(full(c)) ? 0 : (c.html_bytes ?? 0);
        agg.text_count++;
      }
      if (c.audio_hash) {
        agg.audio_count++;
        agg.audio_bytes += c.audio_size ?? 0;
      }
    }
  for (const a of assets)
    for (const agg of [entry(a.book_slug), total]) {
      agg.audio_bytes += a.audio_size ?? 0;
      agg.audio_count++;
    }
  return { ...total, books: [...books.keys()].sort().map((slug) => ({ slug, ...entry(slug) })) };
}
async function lists(
  s: Store,
  slugs: string[],
  assets: Source[],
  sources: Source[],
  catalog: D1Result<Row>[],
) {
  const result: unknown[] = [],
    bodies: string[] = [];
  const [configs, voices, books, treesRow] = await s.batch([
    ["policies"],
    ["rendition_voices"],
    ["SELECT slug,audio_on FROM books"],
    ["SELECT tree_text_hash,tree_audio_hash FROM server_state WHERE id=1"],
  ]);
  const home = await homeSpeech(s);
  const p = policies(home, configs!.results, voices!.results);

  // A cold build has only 20 subrequests including authentication and cache puts.
  const readTree = async (key: unknown) => {
    if (!key) return "[]";
    const obj = await s.get(String(key));
    if (!obj) throw Error("tree unavailable");
    return text(gunzipSync(new Uint8Array(await obj.arrayBuffer())));
  };
  const treesRowData = treesRow!.results[0]!;
  const textRaw = await readTree(treesRowData.tree_text_hash),
    audioRaw = await readTree(treesRowData.tree_audio_hash);
  const trees: { text: Node[]; audio: Node[] } = { text: JSON.parse(textRaw), audio: JSON.parse(audioRaw) };
  function add(url: string, value: unknown, body?: string) {
    const hash = "list-" + digest(canonical([1, url, value]));
    result.push({ path: url, hash, kind: "list", bytes: 0, url });
    if (body != null) bodies.push(JSON.stringify({ hash, kind: "list", digest: digest(body), body }) + "\n");
  }
  const durations = await marksIndex(s);
  for (const slug of slugs) {
    const speech = choices(
      home,
      slug,
      !!books!.results.find((r) => r.slug === slug)?.audio_on,
      p,
      sources.filter((r) => r.book_slug === slug),
      assets.filter((r) => r.book_slug === slug),
    );
    for (const kind of ["text", "audio"] as const) {
      const outlineOf = outline(trees[kind], speech, slug, kind);
      add(
        "/api/contents/" + encode(slug) + "?rendition=" + kind,
        [outlineOf.branch, outlineOf.chapters],
        canonical(attach(outlineOf, slug, durations)),
      );
    }
    add("/api/speech/" + encode(slug), speech, canonical(speech));
  }
  const booksList = await shelf(s, catalog);
  add("/api/books", booksList, JSON.stringify(booksList));
  add("/api/tree", trees.text, textRaw);
  add("/api/tree?rendition=text", trees.text, textRaw);
  add("/api/tree?rendition=audio", trees.audio, audioRaw);
  return { result, bodies };
}
// Immutable marks are summarised together on import, avoiding one R2 read per chapter.
async function marksIndex(s: Store): Promise<Record<string, number>> {
  const obj = await s.get("derived/marks");
  return obj ? obj.json() : {};
}
type Item = Entry & Source;
async function project(s: Store) {
  const [raw, variants, art, ...catalog] = await s.batch([
    [chaptersSql],
    ["speech_assets", null],
    ["dag_artwork"],
    ...shelfQueries,
  ]);
  const chapters = raw!.results as unknown as Item[];
  const assets = variants!.results as unknown as Source[];
  const defaults = new Map(
    catalog[1]!.results.map((r) => [r.book_slug + "/" + r.kind, String(r.default_lang)]),
  );
  const hashes = new Set<string>();
  const docs: DocumentRow[] = [];
  for (const c of chapters) {
    c.default_lang = defaults.get(c.book_slug + "/" + c.rendition)!;
    for (const h of [c.audio_hash, c.marks_hash, c.asset_hash]) if (h) hashes.add(h);
    if (!c.resources) continue;
    const obj: Record<string, string> = JSON.parse(c.resources);
    for (const name of Object.keys(obj).sort()) {
      const hash = obj[name]!;
      hashes.add(hash);
      docs.push({
        book_slug: c.book_slug,
        rendition: c.rendition,
        lang: c.lang,
        rel_path: c.rel_path,
        name,
        hash,
      } as DocumentRow);
    }
  }
  const keys = [...hashes],
    metadata = new Map<string, { size: number; mime: string; condemned_at: number | null }>();
  const lookups: [string, string][] = [];
  for (let i = 0; i < keys.length; i += 20000)
    lookups.push([metadataSql, JSON.stringify(keys.slice(i, i + 20000))]);
  if (lookups.length)
    for (const group of await s.batch<{
      content_hash: string;
      size: number;
      mime: string;
      condemned_at: number | null;
    }>(lookups))
      for (const row of group.results) metadata.set(row.content_hash, row);
  for (const c of chapters) {
    c.audio_size = metadata.get(c.audio_hash!)?.size ?? 0;
    c.marks_size = metadata.get(c.marks_hash!)?.size ?? 0;
    c.asset_size = metadata.get(c.asset_hash!)?.size ?? 0;
  }
  for (const d of docs) {
    const a = metadata.get(d.hash);
    if (!a || a.condemned_at !== null) throw Error("missing resource");
    d.bytes = a.size;
    d.mime = a.mime;
  }
  const slugs = [...new Set(chapters.map((c) => c.book_slug))];
  const listsOf = await lists(
    s,
    slugs,
    assets,
    chapters.filter((c) => c.file_type === "markdown"),
    catalog,
  );
  return { chapters, docs, ready: assets.filter((a) => a.status === "ready"), art: art!.results, listsOf };
}
function dag(
  root: string,
  { chapters, ready, listsOf, art }: Awaited<ReturnType<typeof project>>,
  docs: DocumentRow[],
) {
  const base = { root, protocol_version: 1 };
  const pages = documents(docs);
  const resources: unknown[] = [];
  for (const a of ready)
    for (const k of ["audio", "marks"] as const) {
      const hash = a[k === "audio" ? "audio_hash" : "marks_hash"];
      if (hash)
        resources.push({
          path:
            [a.book_slug, a.rendition, a.lang, "@speech", a.profile, a.rel_path].join("/") +
            "#" +
            k +
            "@" +
            a.profile,
          hash,
          kind: k,
          bytes: (k === "audio" ? a.audio_size : Reflect.get(a, "marks_size")) ?? 0,
          url: "/api/blob/" + hash,
        });
    }
  resources.push(...listsOf.result);
  for (const r of art)
    for (const k of ["cover", "backdrop", "card_backdrop"]) {
      const hash = r[k + "_hash"],
        name = k.replace("_", "-");
      if (hash)
        resources.push({
          path: r.book_slug + "/@" + name,
          kind: name,
          hash,
          bytes: r[k + "_size"] ?? 0,
          url: "/api/" + name + "?book=" + encode(String(r.book_slug)),
        });
    }
  const overlays = new Map(
    chapters
      .filter((c) => c.rendition === "text" && c.rel_path.endsWith(".spoken.md"))
      .map((c) => [full(c), c]),
  );
  for (const c of chapters) {
    const path = full(c),
      q =
        "?path=" +
        encode(c.book_slug + "/" + c.rel_path) +
        "&lang=" +
        encode(c.lang) +
        "&rendition=" +
        encode(c.rendition);
    if (["markdown", "html"].includes(c.file_type)) {
      const script = (lang: string) =>
        overlays.get(full({ ...c, lang, rel_path: c.rel_path.replace(/\.md$/, ".spoken.md") }));
      const hashes = names(c, script(c.lang) ?? script(c.default_lang));
      const legacy = { hash: hashes.text, bytes: c.html_bytes ?? 0, url: "/api/file" + q };
      const page = pages.get(path);
      resources.push({ path, kind: "text", ...(page ? { ...page, legacy } : legacy) });
      if (c.file_type === "markdown")
        for (const k of c.rendition === "text" ? (["spoken", "units"] as const) : (["spoken"] as const))
          resources.push({ path: path + "#" + k, kind: k, hash: hashes[k], bytes: 0, url: "/api/" + k + q });
    }
    for (const k of ["audio", "marks", "asset"] as const) {
      const hash = c[`${k}_hash` as const];
      if (hash)
        resources.push({
          path: path + "#" + k,
          kind: k,
          hash,
          bytes: c[`${k}_size` as const] ?? 0,
          url: k === "audio" ? "/api/audio" + q : "/api/blob/" + hash,
        });
    }
  }
  return utf8(JSON.stringify({ ...base, resources }));
}
export async function manifest(s: Store, req: Request, url: URL, slug: string) {
  const kind = url.pathname.split("/")[2]!,
    q = url.searchParams,
    v2 = q.get("body") === "2" && kind !== "pack";
  const rendition = q.get("rendition") === "audio" ? "audio" : "text";
  if (kind === "books") return Response.json(await shelf(s));
  if (kind === "tree")
    return new Response(await tree(s, rendition), { headers: { "content-type": "application/json" } });
  if (kind === "contents") {
    const nodes = JSON.parse(await tree(s, rendition));
    return Response.json(
      attach(outline(nodes, await bookSpeech(s, slug), slug, rendition), slug, await marksIndex(s)),
    );
  }
  if (kind === "manifest") return book(s, slug, v2);
  if (kind === "pack" && slug) {
    const h = (await s.query<{ pack_hash: string }>("book_pack", slug))[0]?.pack_hash;
    if (!h) return fail(404, "no pack");
    return conditional(req, h) ?? gzip(await bytes(s, h), lines, h);
  }
  const current = await revision(s);
  const build = kind !== "root" && !!current.root;
  const pick = await s.hub("select", {
    method: "POST",
    body: JSON.stringify(current),
    headers: build ? { build: "1" } : {},
  });
  if (!pick.ok) throw empty(503, { "retry-after": "1" });
  const selection = await pick.json<Selection>();
  if (selection.docs === null && (selection.ticket || v2)) {
    const [state, docs] = await s.batch([["state"], ["has_documents"]]);
    const row = state!.results[0]!;
    if (
      (row.root_hash ? String(row.root_hash) + (row.content_epoch ? "." + row.content_epoch : "") : "") !==
      selection.root
    )
      throw empty(503, { "retry-after": "1" });
    selection.docs = !!docs!.results.length;
  }
  const root = selection.root + (v2 && selection.docs ? ".v2" : "");
  const key = "derived/dag/" + root + (kind === "pack" ? ".lists" : kind === "sizes" ? ".sizes" : "");
  const fresh = selection.ticket ? await rebuild(s, selection, key) : undefined;
  const hit = conditional(req, root);
  if (hit) return hit;
  if (kind === "root") return Response.json({ protocol_version: 1, root }, { headers: headers(root) });
  if (kind === "pack" && !root) return fail(404, "no pack");
  if (!root)
    return Response.json(
      { protocol_version: 1, root, ...(kind === "sizes" ? sizes([], [], []) : { resources: [] }) },
      { headers: headers(root) },
    );
  const packed =
    fresh ??
    (await cached(s, selection.generation ? key + "." + selection.generation : key, async () => {
      // Previously published snapshots have separate R2 keys.
      const range = selection.parts?.[key];
      if (selection.parts && !range) throw Error("missing snapshot part");
      const obj = range
        ? await s.get("derived/dag/" + selection.root + "." + selection.generation + ".snapshot", range)
        : await s.get(key);
      if (!obj) throw Error("missing snapshot");
      return new Uint8Array(await obj.arrayBuffer());
    }));
  return gzip(packed, kind === "pack" ? lines : "application/json", root);
}

async function rebuild(s: Store, selection: Selection, key: string) {
  const data = await project(s);
  const check = await revision(s);
  if (check.family !== selection.family || check.root !== selection.root)
    throw empty(503, { "retry-after": "60" });
  // One R2 write per publication. Each member is a complete gzip stream,
  // so a cold reader fetches only the requested bytes with one range read.
  const members: Uint8Array[] = [];
  const parts: NonNullable<Selection["parts"]> = {};
  let size = 0;
  let fresh: Uint8Array | undefined;
  const save = (suffix: string, raw: Uint8Array) => {
    const path = "derived/dag/" + suffix;
    const compressed = gzipSync(raw, { level: 3, mtime: 0 });
    if (path === key) fresh = compressed;
    parts[path] = { offset: size, length: compressed.length };
    size += compressed.length;
    members.push(compressed);
  };
  save(selection.root + ".lists", utf8(data.listsOf.bodies.join("")));
  for (const v2 of selection.docs ? [false, true] : [false]) {
    const root = selection.root + (v2 ? ".v2" : ""),
      docs = v2 ? data.docs : [];
    save(
      root + ".sizes",
      utf8(JSON.stringify({ root, protocol_version: 1, ...sizes(data.chapters, docs, data.ready) })),
    );
    save(root, dag(root, data, docs));
  }
  const blob = new Uint8Array(size);
  let offset = 0;
  for (const bytes of members) {
    blob.set(bytes, offset);
    offset += bytes.length;
  }
  // A builder that lost its lease must never overwrite another builder's
  // bytes underneath the offsets already published for that same root.
  await s.put(
    "derived/dag/" + selection.root + "." + selection.ticket + ".snapshot",
    blob,
    "application/octet-stream",
  );
  selection.parts = parts;
  if (!(await s.hub("commit", { method: "POST", body: JSON.stringify(selection) })).ok)
    throw empty(503, { "retry-after": "1" });
  return fresh;
}

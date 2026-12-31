import { gunzipSync, zlibSync } from "fflate";
import { digest, empty, fail, type Store } from "./store.ts";
import { enqueue } from "./speech.ts";
export const immutable = "private, max-age=31536000, immutable";
const short = "private, max-age=3600";
const documentMime = "application/vnd.liveview.body+gzip; version=2";
export const text = (data: Uint8Array) => new TextDecoder().decode(data);
export async function cached(s: Store, key: string, load: () => Promise<Uint8Array>) {
  const cache = caches.default;
  const url = "https://objects.invalid/" + key;
  const hit = await cache.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const bytes = await load();
  s.ctx.waitUntil(
    cache
      .put(url, new Response(bytes, { headers: { "cache-control": "max-age=31536000" } }))
      .catch(() => undefined),
  );
  return bytes;
}
export function bytes(s: Store, key: string) {
  return cached(s, key, async () => {
    const file = await s.get(key);
    if (!file) throw new Error("unavailable object");
    return new Uint8Array(await file.arrayBuffer());
  });
}
export function gzip(data: Uint8Array, mime: string, etag?: string) {
  return new Response(data, {
    encodeBody: "manual",
    headers: {
      "content-type": mime,
      "content-encoding": "gzip",
      "cache-control": etag ? "private, no-cache" : immutable,
      ...(etag ? { etag: '"' + etag + '"' } : {}),
    },
  });
}
async function binary(s: Store, req: Request, key: string, mime: string, size: number, cache = short) {
  const tag = '"' + key + '"';
  const value = req.headers.get("range")?.trim();
  const m = (req.headers.get("if-range") ?? tag) === tag && value?.match(/^bytes=(\d*)\s*-\s*(\d*)$/);
  const headers = new Headers({
    "accept-ranges": "bytes",
    "content-type": mime,
    "cache-control": cache,
    etag: tag,
  });
  let range: R2Range | undefined;
  if (m && (m[1] || m[2]) && (!m[1] || !m[2] || Number(m[1]) <= Number(m[2]))) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (start > end) return empty(416, { "accept-ranges": "bytes", "content-range": "bytes */" + size });
    range = { offset: start, length: end - start + 1 };
    headers.set("content-range", "bytes " + start + "-" + end + "/" + size);
    headers.set("content-length", String(range.length));
  } else headers.set("content-length", String(size));
  const file = await s.get(key, range);
  if (!file) return fail(404, "blob not found");
  return new Response(file.body, { status: range ? 206 : 200, headers });
}
async function blob(s: Store, req: Request, key: string, cache = short) {
  const meta = (await s.query<{ mime: string; size: number }>("asset", key))[0];
  if (!meta) return fail(404, "blob not found");
  if (meta.mime === documentMime && new URL(req.url).searchParams.get("body") !== "2")
    return fail(404, "blob not found");
  if (meta.mime.startsWith("application/vnd.liveview."))
    return gzip(
      await bytes(s, key),
      meta.mime.includes(".pack+") ? "application/x-ndjson" : "application/json",
    );
  return binary(s, req, key, meta.mime, meta.size, cache);
}
export interface Chapter {
  book_slug: string;
  rendition: string;
  lang: string;
  rel_path: string;
  default_lang: string;
  file_type: string;
  content_hash: string;
  render_version: number;
  body_hash: string | null;
  asset_hash: string | null;
  audio_hash: string | null;
  marks_hash: string | null;
  speech_hash: string | null;
  audio_on: number;
  pack_hash: string | null;
  resources: string;
  audio_size: number;
}
export async function findChapter(s: Store, q: URLSearchParams, audio = false) {
  const path = q.get("path") ?? "",
    parts = path.split("/"),
    slug = parts.shift();
  if (!slug || !parts.length || parts.some((v) => !v || v === "." || v === ".." || v.includes("\0"))) return;
  const requested = audio && q.get("rendition") !== "text" ? "audio" : q.get("rendition");
  const r = (
    await s.query<{ kind: string; default_lang: string }>(
      `SELECT r.kind,r.default_lang FROM renditions r JOIN books b ON b.slug=r.book_slug
 WHERE r.book_slug=?1 AND (r.kind=?2 OR r.kind=b.default_rendition) ORDER BY r.kind IS ?2 DESC LIMIT 1`,
      slug,
      requested,
    )
  )[0];
  if (!r || (audio && requested === "audio" && r.kind !== "audio")) return;
  const load = async (kind: string, rel: string) =>
    (
      await s.query<Chapter>(
        `SELECT c.*,b.audio_on,b.pack_hash,r.default_lang,a.size AS audio_size
 FROM chapters c JOIN books b ON b.slug=c.book_slug JOIN renditions r ON r.book_slug=b.slug AND r.kind=c.rendition
 LEFT JOIN assets a ON a.content_hash=c.audio_hash
 WHERE c.book_slug=?1 AND c.rendition=?2 AND c.rel_path=?3 AND c.lang IN (?4,?5) ORDER BY c.lang=?4 DESC LIMIT 1`,
        slug,
        kind,
        rel,
        q.get("lang") ?? r.default_lang,
        r.default_lang,
      )
    )[0];
  const rel = parts.join("/");
  const row = await load(r.kind, rel);
  if (!row && r.kind === "audio" && rel.endsWith(".spoken.md"))
    return load("text", rel.replace(/\.spoken\.md$/, ".md"));
  return row;
}
export function names(
  c: Pick<Chapter, "content_hash" | "render_version" | "lang">,
  overlay?: { lang: string; content_hash: string },
) {
  const base = c.content_hash + (c.render_version > 1 ? ":r" + c.render_version : "");
  return {
    text: base,
    units: base + ":units",
    spoken:
      base +
      ":spoken" +
      (overlay ? ":" + (overlay.lang === c.lang ? "" : overlay.lang + ":") + overlay.content_hash : ""),
  };
}
async function extra(s: Store, c: Chapter, kind: "spoken" | "units") {
  if (!c.pack_hash) return fail(404, "File not found");
  const overlay =
    c.rendition === "text" && kind === "spoken"
      ? (
          await s.query<{ lang: string; content_hash: string }>(
            "SELECT lang,content_hash FROM chapters WHERE book_slug=?1 AND rendition='text' AND rel_path=?2 AND lang IN (?3,?4) ORDER BY lang=?3 DESC LIMIT 1",
            c.book_slug,
            c.rel_path.replace(/\.md$/, ".spoken.md"),
            c.lang,
            c.default_lang,
          )
        )[0]
      : undefined;
  const hash = names(c, overlay)[kind];
  const pack = text(gunzipSync(await bytes(s, c.pack_hash)));
  for (const line of pack.split("\n")) {
    if (!line) continue;
    const item = JSON.parse(line);
    if (item.hash === hash && item.kind === kind)
      return new Response(item.body, { headers: { "content-type": "application/json" } });
  }
  return fail(404, "File not found");
}
export async function content(s: Store, req: Request, url: URL, param: string) {
  const q = url.searchParams,
    kind = url.pathname.slice(5);
  if (param) return blob(s, req, param, immutable);
  if (["cover", "backdrop", "card-backdrop", "artwork"].includes(kind)) {
    const slug = q.get("book") ?? "";
    const b = (
      await s.query<{ cover_hash: string; backdrop_hash: string; card_backdrop_hash: string }>(
        "SELECT cover_hash,backdrop_hash,card_backdrop_hash FROM books WHERE slug=?1",
        slug,
      )
    )[0];
    if (!b && kind === "artwork") return fail(404, "no such book");
    const h =
      kind === "backdrop"
        ? b?.backdrop_hash
        : kind === "card-backdrop"
          ? b?.card_backdrop_hash
          : b?.cover_hash;
    if (h) return blob(s, req, h);
    if (kind === "artwork")
      return new Response(gradient(slug), {
        headers: { "content-type": "image/png", "cache-control": immutable },
      });
    return fail(404, "no " + kind.replace("-", " "));
  }
  const audio = kind === "audio" || kind === "marks";
  const c = await findChapter(s, q, audio);
  if (!c) {
    if (kind === "file") return Response.json({ error: "File not found" }, { status: 404 });
    return fail(404, audio && q.get("rendition") !== "text" ? "audio not available" : "File not found");
  }
  if (audio) {
    if (!c.audio_hash) {
      if (c.audio_on && c.speech_hash) {
        await enqueue(s, c);
        return empty(503, { "retry-after": "60" });
      }
      return fail(404, kind + " not available");
    }
    if (kind === "marks")
      return c.marks_hash
        ? new Response(await bytes(s, c.marks_hash), { headers: { "content-type": "application/json" } })
        : fail(404, "marks not available");
    const phrase = s.env.END_PHRASES?.[c.lang];
    if (q.get("tail") === "bookend" && q.get("rendition") !== "text" && phrase) {
      const tail = c.audio_hash + ".tail.mp324c." + digest(phrase);
      s.counts.r2_reads++;
      const obj = await s.env.OBJECTS.head(tail);
      if (obj) return binary(s, req, tail, "audio/x-caf", obj.size);
    }
    return binary(s, req, c.audio_hash, "audio/x-caf", c.audio_size);
  }
  if (kind === "raw") return c.asset_hash ? blob(s, req, c.asset_hash) : fail(404, "not a binary asset");
  if (kind === "spoken" || kind === "units")
    return c.file_type === "markdown" ? extra(s, c, kind) : fail(400, "not a markdown chapter");
  const doc = JSON.parse(c.resources).body;
  if (q.get("body") === "2" && doc) return gzip(await bytes(s, doc), "application/json", doc);
  const html = c.body_hash ? JSON.parse(text(gunzipSync(await bytes(s, c.body_hash)))).html : null;
  return Response.json({ path: q.get("path"), lang: c.lang, file_type: c.file_type, content: html ?? "" });
}

// Same 135 degree, 512 pixel lock-screen artwork as src/artwork.rs.
function gradient(slug: string) {
  let hash = 0;
  for (let i = 0; i < slug.length; i++) hash = (Math.imul(hash, 31) + slug.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  const rgb = (h: number, s: number, l: number) =>
    [0, 8, 4].map((n) => {
      const k = (n + h / 30) % 12;
      return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    });
  const a = rgb(hue, 0.52, 0.52),
    b = rgb((hue + 38) % 360, 0.48, 0.42);
  const pixels = new Uint8Array(512 * 1537);
  for (let y = 0; y < 512; y++)
    for (let x = 0; x < 512; x++)
      for (let c = 0; c < 3; c++)
        pixels[y * 1537 + 1 + x * 3 + c] = Math.round(a[c]! + ((b[c]! - a[c]!) * (x + y)) / 1022);
  const out = [137, 80, 78, 71, 13, 10, 26, 10];
  function u32(n: number) {
    out.push(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  }
  function chunk(name: string, data: Uint8Array) {
    u32(data.length);
    let crc = -1;
    for (const v of [...new TextEncoder().encode(name), ...data]) {
      out.push(v);
      crc ^= v;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    u32(~crc);
  }
  chunk("IHDR", Uint8Array.of(0, 0, 2, 0, 0, 0, 2, 0, 8, 2, 0, 0, 0));
  chunk("IDAT", zlibSync(pixels));
  chunk("IEND", new Uint8Array());
  return Uint8Array.from(out);
}

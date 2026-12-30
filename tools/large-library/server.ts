// The server a device with the large library follows, and the page that gives a
// browser that library as an installed app holds it.

import { join, normalize } from "node:path";
import { type Library, library, packLines, type PublishedBody } from "./library.ts";

const SEED_PACK = 400;

export interface LibraryServer {
  readonly origin: string;
  /** Publish this edition from now on. */
  publish(edition: 1 | 2): void;
  /** Nothing is answered any more. */
  cut: boolean;
  /** The library's own addresses fail, so that no app fills itself meanwhile. */
  held: boolean;
  /** Address of every request since the last `publish`. */
  readonly requests: string[];
  stop(): void;
}

/** Runs in the page: writes the first edition with the stores, indexes and rows
 *  of an installed app that has downloaded everything, in place of what is there. */
async function seedPage(origin: string, packs: number): Promise<void> {
  const open = indexedDB.open("liveview-replica", 2);
  open.onupgradeneeded = () => {
    const db = open.result;
    const blobs = db.createObjectStore("blobs", { keyPath: "hash" });
    blobs.createIndex("by-kind", "kind");
    blobs.createIndex("lru", ["pinned", "mtime"]);
    blobs.createIndex("by-present", "present");
    db.createObjectStore("paths", { keyPath: "path" });
    db.createObjectStore("meta", { keyPath: "key" });
    db.createObjectStore("agg", { keyPath: "kind" });
    db.createObjectStore("apm", { keyPath: "event_id" }).createIndex("by-ts", "ts");
  };
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const write = (work: (txn: IDBTransaction) => void): Promise<void> =>
    new Promise((resolve, reject) => {
      const txn = db.transaction(["blobs", "paths", "meta", "agg"], "readwrite");
      txn.oncomplete = () => resolve();
      txn.onabort = () => reject(txn.error);
      work(txn);
    });
  await write((txn) => {
    for (const name of ["blobs", "paths", "meta", "agg"]) txn.objectStore(name).clear();
  });
  const encoder = new TextEncoder();
  const old = Date.now() - 4 * 86_400_000;
  const totals = new Map<string, { count: number; bytes: number }>();
  for (let pack = 0; pack < packs; pack++) {
    const files: PublishedBody[] = await (await fetch(`${origin}/gate/pack/${pack}`)).json();
    await write((txn) => {
      for (const { path, hash, kind, bytes, url, body } of files) {
        txn.objectStore("paths").put({ path, hash, kind, bytes, url });
        const data = body === undefined ? undefined : encoder.encode(body).buffer;
        // The manifest gives no size for derived bodies; the download notes theirs.
        const size = bytes || (data?.byteLength ?? 0);
        const row = { hash, kind, bytes: size, pinned: 0, mtime: old, present: 1 };
        txn.objectStore("blobs").put(data === undefined ? row : { ...row, data });
        const group = kind === "audio" ? "audio" : /cover|backdrop|asset/.test(kind) ? "artwork" : "text";
        for (const name of ["all", group]) {
          const sum = totals.get(name) ?? { count: 0, bytes: 0 };
          totals.set(name, { count: sum.count + 1, bytes: sum.bytes + size });
        }
      }
    });
  }
  await write((txn) => {
    for (const [kind, { count, bytes }] of totals) {
      txn.objectStore("agg").put({
        kind, cachedCount: count, cachedBytes: bytes, totalCount: count, totalBytes: bytes, pinnedBytes: 0,
      });
    }
    txn.objectStore("meta").put({ key: "protocol_version", value: 1 });
    txn.objectStore("meta").put({ key: "root", value: "root-1" });
  });
  db.close();
}

const normalized = (url: URL): string => url.pathname + decodeURIComponent(url.search);

export function startLibraryServer(dist: string, port = 0, books?: number): LibraryServer {
  const editions = new Map<1 | 2, Library>();
  const editionOf = (edition: 1 | 2): Library => {
    const known = editions.get(edition) ?? library(edition, books);
    editions.set(edition, known);
    return known;
  };
  let published = editionOf(1);
  let byUrl = new Map<string, PublishedBody>();
  let dag = "";
  const requests: string[] = [];
  // The native app's page has an origin of its own.
  const open = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  const json = (body: string): Response =>
    new Response(body, { headers: { "content-type": "application/json", ...open } });
  const seeding = (origin: string): string =>
    `${seedPage.toString()}\nseedPage(${JSON.stringify(origin)}, ${Math.ceil(editionOf(1).files.length / SEED_PACK)})`;

  const answer = async (url: URL): Promise<Response> => {
    const address = normalized(url);
    if (address === "/gate/seed") {
      return new Response(
        `<!doctype html><title>seeding</title><script type="module">
${seeding("")}.then(() => { document.title = "seeded"; }, (error) => { document.title = String(error); });
</script>`,
        { headers: { "content-type": "text/html" } },
      );
    }
    // For a page that is not ours, and for a gate in another process.
    if (address === "/gate/seed.js") return new Response(seeding(""), { headers: open });
    if (address === "/gate/hold") {
      server.held = true;
      return json("true");
    }
    if (address === "/gate/publish/1" || address === "/gate/publish/2") {
      server.held = false;
      server.publish(address.endsWith("1") ? 1 : 2);
      return json("true");
    }
    if (address === "/gate/requests") return json(JSON.stringify(requests));
    if (address.startsWith("/gate/pack/")) {
      const from = Number(address.slice("/gate/pack/".length)) * SEED_PACK;
      return json(JSON.stringify(editionOf(1).files.slice(from, from + SEED_PACK)));
    }
    requests.push(address);
    if (address.startsWith("/api/")) {
      if (server.held) return new Response("later", { status: 503, headers: open });
      // The iOS gate also runs a pinned reader that predates the body query.
      if (address === "/api/root?body=2" || address === "/api/root") {
        return json(JSON.stringify({ protocol_version: 1, root: published.root }));
      }
      if (address === "/api/dag?body=2" || address === "/api/dag") return json(dag);
      if (address === "/api/pack" || address.startsWith("/api/pack/")) {
        const lines = packLines(published, address);
        if (lines === undefined) return new Response("no pack", { status: 404, headers: open });
        return new Response(Bun.gzipSync(lines), {
          headers: { "content-type": "application/x-ndjson", "content-encoding": "gzip", ...open },
        });
      }
      const file = byUrl.get(address);
      if (file?.body !== undefined) return json(file.body);
      if (/^\/api\/(progress|tasks)/.test(address)) return json("[]");
      if (address.startsWith("/api/settings")) return json("{}");
      return new Response("missing", { status: 404, headers: open });
    }
    const path = normalize(url.pathname === "/" ? "/index.html" : url.pathname);
    const file = Bun.file(join(dist, path));
    return await file.exists() ? new Response(file) : new Response("missing", { status: 404 });
  };

  const http = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 60,
    fetch: async (request) => {
      if (server.cut) return await new Promise<never>(() => undefined);
      if (request.method === "OPTIONS") return new Response(null, { headers: open });
      return await answer(new URL(request.url));
    },
  });

  const server: LibraryServer = {
    origin: `http://127.0.0.1:${http.port}`,
    cut: false,
    held: false,
    requests,
    publish(edition) {
      published = editionOf(edition);
      byUrl = new Map(published.files.flatMap((file) => [
        [file.url, file],
        [`/api/blob/${file.hash}`, file],
      ]));
      dag = JSON.stringify({
        protocol_version: 1,
        root: published.root,
        resources: published.files.map(({ body: _body, ...resource }) => resource),
      });
      requests.length = 0;
    },
    stop() {
      void http.stop(true);
    },
  };
  server.publish(1);
  return server;
}

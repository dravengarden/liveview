// A made-up library and the server that publishes it, with the resource shapes
// a real server lists. Tests switch the server's behaviour while it runs.

import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Manifest, Resource } from "../schema.domain.ts";

export interface PublishedFile extends Resource {
  readonly body: string;
}

const digest = (body: string): string => bytesToHex(blake3(new TextEncoder().encode(body)));

const blob = (path: string, kind: string, body: string, url?: string): PublishedFile => {
  const hash = digest(body);
  return { path, kind, body, hash, bytes: body.length, url: url ?? `/api/blob/${hash}` };
};

export interface ChapterVersion {
  readonly text: string;
  /** Leave out for a chapter without narration. */
  readonly audio?: string;
}

/** An image as the chapters of its edition name it (`img/a.png`). */
export const imageFile = (slug: string, name: string, body: string): PublishedFile =>
  blob(`${slug}/text/en/${name}#asset`, "asset", body);

/** One text chapter with its transcript, units, narration and marks. */
export function chapterFiles(slug: string, rel: string, version: ChapterVersion): PublishedFile[] {
  const doc = `${slug}/text/en/${rel}`;
  const query = `path=${slug}/${rel}&lang=en&rendition=text`;
  const source = digest(version.text);
  const files: PublishedFile[] = [
    {
      path: doc,
      kind: "text",
      hash: source,
      bytes: version.text.length,
      url: `/api/file?${query}`,
      body: JSON.stringify({ path: `${slug}/${rel}`, lang: "en", file_type: "markdown", content: version.text }),
    },
    {
      path: `${doc}#spoken`,
      kind: "spoken",
      hash: `${source}:spoken`,
      bytes: 0,
      url: `/api/spoken?${query}`,
      body: JSON.stringify({ lang: "en", sentences: [version.text] }),
    },
    {
      path: `${doc}#units`,
      kind: "units",
      hash: `${source}:units`,
      bytes: 0,
      url: `/api/units?${query}`,
      body: JSON.stringify({ lang: "en", units: [version.text] }),
    },
  ];
  if (version.audio !== undefined) {
    files.push(
      blob(`${doc}#audio`, "audio", version.audio, `/api/audio?${query}`),
      blob(`${doc}#marks`, "marks", JSON.stringify([{ t: 0, audio: version.audio }])),
    );
  }
  return files;
}

/** One book: chapters by relative path, its artwork and an inline image. */
export function bookFiles(
  slug: string,
  chapters: Readonly<Record<string, ChapterVersion>>,
  edition = "1",
): PublishedFile[] {
  return [
    ...Object.entries(chapters).flatMap(([rel, version]) => chapterFiles(slug, rel, version)),
    blob(`${slug}/@cover`, "cover", `cover ${slug} ${edition}`, `/api/cover?book=${slug}`),
    blob(`${slug}/@card-backdrop`, "card-backdrop", `card ${slug} ${edition}`, `/api/card-backdrop?book=${slug}`),
    blob(`${slug}/text/en/img/map.svg#asset`, "asset", `<svg><!-- ${slug} ${edition} --></svg>`),
  ];
}

/** The published lists, addressed by the deploy root as older servers do. */
export function withLists(root: string, files: readonly PublishedFile[]): PublishedFile[] {
  const slugs = [...new Set(files.map((file) => file.path.split("/")[0] ?? ""))];
  const chapters = files.filter((file) => file.kind === "text").map(({ path }) => ({
    name: path.split("/").at(-1),
    path,
    is_dir: false,
    children: [],
  }));
  const list = (url: string, body: unknown): PublishedFile => ({
    path: url,
    url,
    kind: "list",
    bytes: 0,
    hash: `${root}:${url}`,
    body: JSON.stringify(body),
  });
  return [
    ...files,
    list("/api/books", slugs.map((slug) => ({ slug, root }))),
    list("/api/tree", chapters),
    list("/api/tree?rendition=text", chapters),
    list("/api/tree?rendition=audio", []),
    ...slugs.map((slug) =>
      list(`/api/contents/${slug}?rendition=text`, chapters.filter(({ path }) => path.startsWith(`${slug}/`)))
    ),
  ];
}

/** A pack as the server sends it, unpacked: a line for each of the files. */
export const packOf = (files: readonly PublishedFile[]): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(
    files.map(({ hash, kind, body }) => `${JSON.stringify({ hash, kind, digest: digest(body), body })}\n`).join(""),
  );

const inPack = (address: string) => ({ kind, path }: PublishedFile): boolean =>
  address === "/api/pack"
    ? kind === "list"
    : /^(text|spoken|units|marks)$/.test(kind) && `/api/pack/${path.split("/")[0]}` === address;

export const manifestOf = (root: string, files: readonly PublishedFile[]): Manifest => ({
  protocol_version: 1,
  root,
  resources: files.map(({ body: _body, ...resource }) => resource),
});

/** How the server treats a body request (`/api/root` and `/api/dag` stay up
 *  unless the network is cut). */
export type BodyAnswer = "serve" | "fail" | "stall" | "stall-body" | "html" | "garbage" | "error";

export interface LibraryServer {
  readonly calls: string[];
  /** Everything fails, as with no network at all. */
  cut: boolean;
  bodies: BodyAnswer;
  /** Overrides `bodies` for one resource; return undefined to keep it. */
  answer: ((file: PublishedFile) => BodyAnswer | Response | undefined) | undefined;
  /** Sends a pack. Without it the server has none, as before they existed. */
  pack: ((lines: Uint8Array<ArrayBuffer>, address: string) => Response) | undefined;
  publish(root: string, files: readonly PublishedFile[]): void;
  readonly files: readonly PublishedFile[];
  install(): () => void;
}

const normalized = (url: string): string => {
  const parsed = new URL(url, "http://library.test");
  return parsed.pathname + decodeURIComponent(parsed.search);
};

export function libraryServer(): LibraryServer {
  let root = "";
  let files: readonly PublishedFile[] = [];
  const reply = (file: PublishedFile, how: BodyAnswer, signal?: AbortSignal | null): Promise<Response> => {
    switch (how) {
      case "serve":
        return Promise.resolve(new Response(file.body, { status: 200 }));
      case "fail":
        return Promise.resolve(new Response("unavailable", { status: 503 }));
      case "html":
        return Promise.resolve(
          new Response("<!doctype html><title>Welcome</title>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        );
      case "garbage":
        return Promise.resolve(new Response("not the published bytes", { status: 200 }));
      case "error":
        return Promise.resolve(Response.json({ error: "busy" }));
      case "stall-body":
        // The headers and nothing after them.
        return Promise.resolve(
          new Response(
            new ReadableStream({
              start: (controller) => {
                signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
              },
            }),
            { status: 200 },
          ),
        );
      case "stall":
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
    }
  };
  const server: LibraryServer = {
    calls: [],
    cut: false,
    bodies: "serve",
    answer: undefined,
    pack: undefined,
    get files() {
      return files;
    },
    publish(nextRoot, nextFiles) {
      root = nextRoot;
      files = nextFiles;
    },
    install() {
      const original = globalThis.fetch;
      const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = normalized(input instanceof Request ? input.url : String(input));
        server.calls.push(url);
        if (server.cut) throw new TypeError("network is down");
        if (url === "/api/root?body=2") return Response.json({ protocol_version: 1, root });
        if (url === "/api/dag?body=2") return Response.json(manifestOf(root, files));
        if (server.pack && url.startsWith("/api/pack")) return server.pack(packOf(files.filter(inPack(url))), url);
        const file = files.find((entry) => normalized(entry.url) === url || url === `/api/blob/${entry.hash}`);
        if (!file) return new Response("missing", { status: 404 });
        const how = server.answer?.(file) ?? server.bodies;
        return how instanceof Response ? how : reply(file, how, init?.signal);
      };
      // SAFETY: the replica only calls fetch; Bun's `preconnect` is not used.
      globalThis.fetch = handler as typeof fetch;
      return () => {
        globalThis.fetch = original;
      };
    },
  };
  return server;
}

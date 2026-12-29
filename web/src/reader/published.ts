// The publisher supplies one self-contained module and one or two stylesheets.
// Keep the module only for this build. Nothing in a chapter resolves to the network.
import { CONTRACT } from "liveview-renderer/contract";
import type { ControlStore } from "liveview-renderer/client";
import { isBodyOf } from "@/replica/body-check.ts";
import { rendererSamples, storedDocument, type StoredDocument } from "@/replica/document.ts";
import { decodeEntities, type Published } from "./article.domain.ts";
import type { ChapterRequest } from "./chapter.domain.ts";
import { stageBlocks } from "./paint.ts";

type Client = typeof import("liveview-renderer/client");
let client: { hash: string; module: Promise<Client> } | undefined;
const prepared = new WeakMap<Published, DocumentFragment>();
let releaseWarm: (() => void) | undefined;
const clients = new WeakMap<Published, Client>();

// A browser module, independent of the app's build graph. The event is
// private to this installation and carries the module namespace synchronously.
async function install(url: string): Promise<Client> {
  const script = document.createElement("script");
  script.type = "module";
  const source = `import * as client from ${JSON.stringify(url)};
    document.dispatchEvent(new CustomEvent(import.meta.url, {detail: client}));`;
  script.src = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const controller = new AbortController();
  try {
    return await new Promise<Client>((resolve, reject) => {
      document.addEventListener(script.src, (event) => {
        if (event instanceof CustomEvent && typeof event.detail?.enhance === "function") resolve(event.detail);
      }, { signal: controller.signal });
      const fail = (): void => reject(new Error("Renderer module unavailable"));
      script.onerror = fail;
      script.onload = fail; // A valid module has delivered its namespace by now.
      document.head.append(script);
    });
  } finally {
    controller.abort();
    script.remove();
    URL.revokeObjectURL(script.src);
  }
}

async function loadClient(hash: string, data: ArrayBuffer): Promise<Client> {
  if (client?.hash === hash) return client.module;
  const url = URL.createObjectURL(new Blob([checked(hash, data)], { type: "text/javascript" }));
  try {
    const module = install(url);
    client = { hash, module };
    return await module;
  } catch (error) {
    if (client?.hash === hash) client = undefined;
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface ImageFile {
  readonly url: string;
  readonly width: number | null;
  readonly height: number | null;
}

export function localImages(html: string, files: ReadonlyMap<string, ImageFile>): string {
  return html.replace(/<img\b[^>]*>/g, (tag) => {
    const src = / src="([^"]+)"/.exec(tag)?.[1];
    if (!src) throw new Error("Missing image source");
    const path: string[] = [];
    for (const part of decodeEntities(src).split(/[?#]/)[0]!.split("/")) {
      const name = decodeURIComponent(part);
      if (!name || name === ".") continue;
      if (name === ".." && path.length && path.at(-1) !== "..") path.pop();
      else path.push(name);
    }
    const file = files.get(path.join("/"));
    if (!file) throw new Error("Missing image");
    const size = file.width && file.height
      ? ` style="aspect-ratio:auto ${file.width}/${file.height}"` +
        (/ (?:width|height)=/.test(tag) ? "" : ` width="${file.width}" height="${file.height}"`)
      : "";
    if (!file.url) {
      // An img without a source ignores its dimensions in some engines.
      // Keep the publisher's escaped alt text, without a broken network URL.
      const alt = (/ alt="([^"]*)"/.exec(tag)?.[1] ?? "").replaceAll("<", "&lt;");
      const box = file.width && file.height
        ? `width:min(100%,${file.width}px);aspect-ratio:${file.width} / ${file.height};` : "";
      return `<span role="img" aria-label="${alt}" style="display:inline-block;vertical-align:middle;overflow:auto;${box}">${alt}</span>`;
    }
    const fragment = src.includes("#") ? src.slice(src.indexOf("#")) : "";
    return tag.replace(` src="${src}"`, () => ` src="${file.url}${fragment}"${size}`);
  });
}

function checked(hash: string, data: ArrayBuffer | undefined): ArrayBuffer {
  if (!data || !isBodyOf({ kind: "dependency", hash, url: "" }, data)) throw new Error("Incomplete document");
  return data;
}

// Share identical styles across a chapter change. Decode the bundled faces
// before insertion so the first layout uses the final glyph metrics.
const sheets = new Map<string, { element: HTMLStyleElement; ready: Promise<unknown>; users: number }>();

function style(hash: string, data: ArrayBuffer, cleanup: (() => void)[]): Promise<unknown> {
  let sheet = sheets.get(hash);
  if (!sheet) {
    const element = document.createElement("style");
    element.textContent = new TextDecoder().decode(data);
    const before = new Set(document.fonts);
    document.head.append(element);
    const ready = Promise.all([...document.fonts].filter((face) => !before.has(face)).map((face) => face.load()));
    sheet = { element, ready, users: 0 };
    sheets.set(hash, sheet);
  }
  const active = sheet;
  active.users++;
  cleanup.push(() => {
    if (--active.users === 0) {
      active.element.remove();
      sheets.delete(hash);
    }
  });
  return active.ready;
}

async function prepare(stored: StoredDocument, lang: string, cleanup: (() => void)[], warm = false) {
  const decode = (data: ArrayBuffer): string => new TextDecoder().decode(data);
  const body: unknown = JSON.parse(decode(stored.data));
  if (!body || typeof body !== "object" || !("v" in body) || body.v !== 2 ||
    !("contract" in body) || body.contract !== CONTRACT || !("html" in body) || typeof body.html !== "string" ||
    !("resources" in body) || !Array.isArray(body.resources)) throw new Error("Unsupported document");
  const styles: (() => Promise<unknown>)[] = [];
  const images = new Map<string, ImageFile>();
  let script: { hash: string; data: ArrayBuffer } | undefined;
  let styled = false;
  for (const resource of body.resources) {
    const { hash, name, mime, width, height } = resource;
    // The replica checks BLAKE3 before every write. Check executable bytes
    // again before handing them to the module loader.
    const data = stored.files.get(hash);
    if (!data && name.startsWith("image:")) {
      images.set(name.slice(6), { url: "", width, height });
      continue;
    }
    if (!data) throw new Error("Incomplete document");
    if (name === "client.js") script = { hash, data };
    else if (name === "style.css" || name === "math.css") {
      styles.push(() => style(hash, data, cleanup));
      if (name === "style.css") styled = true;
    } else if (name.startsWith("image:")) {
      if (warm) continue;
      const url = URL.createObjectURL(new Blob([data], { type: mime }));
      cleanup.push(() => URL.revokeObjectURL(url));
      images.set(name.slice(6), { url, width, height });
    } else throw new Error("Unknown dependency");
  }
  if (!styled || !script) throw new Error("Missing renderer");
  if (!warm && body.resources.some(({ name, hash }) =>
    (name === "style.css" || name === "math.css") && !sheets.has(hash))) releaseWarm?.();
  const unknown = [...images].filter(([, file]) => file.url && (!file.width || !file.height));
  const sizes = unknown.map(async ([name, { url }]) => {
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      images.set(name, { url, width: image.naturalWidth, height: image.naturalHeight });
    } catch {
      // Keep the authored alt text even on a device without this codec.
    }
  });
  const outline = "outline" in body && Array.isArray(body.outline) ? body.outline.flatMap((heading) =>
    typeof heading?.text === "string" && typeof heading.block === "string"
      ? [{ text: heading.text, block: heading.block }] : []) : [];
  const page: Published = { hash: stored.hash, lang, outline, staged: body.html.length > 100_000 };
  const ready = Promise.all([loadClient(script.hash, script.data), ...styles.map((load) => load()), ...sizes]);
  if (warm) {
    await ready;
    return { page, html: "" };
  }
  const source = body.html;
  const parse = async (): Promise<string> => {
    if (sizes.length) await Promise.all(sizes);
    const html = localImages(source, images);
    if (!page.staged) return html;
    const template = document.createElement("template");
    template.innerHTML = html;
    stageBlocks(template.content);
    prepared.set(page, template.content);
    await new Promise<void>((resume) => setTimeout(resume, 0));
    return html;
  };
  const [[module], html] = await Promise.all([ready, parse()]);
  clients.set(page, module);
  return { page, html };
}

// CSS and the client are shared by hash. A cold chapter still takes the
// ordinary path. A settled shelf can pay for fonts before the first tap.
export function warmRenderer(): () => void {
  const cleanup: (() => void)[] = [];
  let stopped = false;
  const release = (): void => {
    stopped = true;
    if (releaseWarm === release) releaseWarm = undefined;
    for (const remove of cleanup.splice(0)) remove();
  };
  const warm = async (): Promise<void> => {
    if (stopped || client || typeof document === "undefined") return;
    for (const path of rendererSamples()) {
      const stored = await storedDocument(path, true);
      if (stopped || client) return;
      if (!stored) continue;
      releaseWarm = release;
      await prepare(stored, "", cleanup, true);
      return;
    }
  };
  const timer = setTimeout(() => void warm().catch(release), 500);
  return () => {
    clearTimeout(timer);
    release();
  };
}

export async function openPublished({ path, rendition, lang }: ChapterRequest) {
  const [book, ...file] = path.split("/");
  const cleanup: (() => void)[] = [];
  const dispose = (): void => cleanup.splice(0).forEach((release) => release());
  try {
    const stored = await storedDocument(`${book}/${rendition}/${lang}/${file.join("/")}`);
    if (!stored) return undefined;
    return { ...await prepare(stored, lang, cleanup), dispose };
  } catch {
    dispose();
    return undefined;
  }
}

function controls(scope: string): ControlStore {
  const values = new Map<string, Readonly<Record<string, unknown>>>();
  return {
    load(block) {
      try {
        const cached = values.get(block);
        if (cached) return cached;
        const value: unknown = JSON.parse(localStorage.getItem(scope + block) ?? "null");
        if (value && typeof value === "object") return { ...value };
      } catch {
        // Private browsing or damaged data. Use the authored starting values.
      }
      return undefined;
    },
    save(block, next) {
      values.set(block, next);
      setTimeout(() => {
        try {
          localStorage.setItem(scope + block, JSON.stringify(next));
        } catch {
          // The control remains usable even when storage is full.
        }
      }, 0);
    },
  };
}

export function insertPublished(root: HTMLElement, page: Published, html: string): void {
  const fragment = prepared.get(page);
  if (!fragment || root.firstChild) return;
  if (fragment.firstChild) root.append(fragment);
  else root.innerHTML = html;
}

export function mountPublished(scroller: HTMLElement, page: Published, path: string): () => void {
  const root = scroller.querySelector<HTMLElement>(".doc");
  if (!root) return () => undefined;
  try {
    const module = clients.get(page);
    if (module) return module.enhance(root, {}, controls(`lv.controls:${path}:${page.hash}:`));
  } catch {
    // The static document still works if an installer fails.
  }
  root.dataset["static"] = "";
  return () => { delete root.dataset["static"]; };
}

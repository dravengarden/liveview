// Whether an answer is the body that a manifest entry names. A captive portal,
// a proxy or an old server answers 200 with something else, and a body is kept
// for as long as its hash is listed.

import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/** Kinds whose hash is the digest of the bytes themselves. */
const DIGESTED = new Set(["bundle", "marks", "asset", "cover", "backdrop", "card-backdrop"]);

interface Named {
  readonly hash: string;
  readonly kind: string;
  readonly url: string;
}

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasList = (value: Json, key: string): boolean => Array.isArray(value[key]);

const listOf = (value: unknown, entry: (item: Json) => boolean): boolean =>
  Array.isArray(value) && value.every((item) => isObject(item) && entry(item));

/** Whether the answer is the list that this address names. The addresses are
 *  those of `list_resources` in src/http/manifest.rs. A list this app does not
 *  know may look like anything but an error document. */
export function isListAt(url: string, value: unknown): boolean {
  const path = url.replace(/[?#].*$/, "");
  if (path === "/api/books") return listOf(value, ({ slug }) => typeof slug === "string");
  if (path === "/api/tree" || path.startsWith("/api/contents/")) {
    return listOf(value, (node) =>
      typeof node["path"] === "string" && typeof node["name"] === "string" && hasList(node, "children"));
  }
  if (path.startsWith("/api/speech/")) {
    return isObject(value) && hasList(value, "chapters");
  }
  return typeof value === "object" && value !== null && !("error" in value);
}

function hasShape(kind: string, value: unknown, url: string): boolean {
  if (kind === "list") return isListAt(url, value);
  if (kind === "json") return typeof value === "object" && value !== null;
  if (!isObject(value)) return false;
  switch (kind) {
    case "text":
      return typeof value["content"] === "string";
    case "spoken":
      return hasList(value, "sentences");
    case "units":
      return hasList(value, "units");
    default:
      return true;
  }
}

export function isJsonBody(kind: string): boolean {
  return kind === "text" || kind === "spoken" || kind === "units" || kind === "list" ||
    kind === "json";
}

/** Whether a body could be JSON at all: enough to tell a web page from an
 *  answer without reading a whole chapter. */
export function opensAsJson(body: ArrayBuffer): boolean {
  for (const byte of new Uint8Array(body)) {
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    return byte === 0x7b || byte === 0x5b;
  }
  return false;
}

export function isBodyOf({ hash, kind, url }: Named, body: ArrayBuffer): boolean {
  if (kind === "document" || kind === "dependency") {
    return bytesToHex(blake3(new Uint8Array(body))) === hash;
  }
  if (DIGESTED.has(kind) && /^[0-9a-f]{64}$/.test(hash)) {
    return bytesToHex(blake3(new Uint8Array(body))) === hash;
  }
  if (!isJsonBody(kind)) return true;
  try {
    return hasShape(kind, JSON.parse(new TextDecoder().decode(body)), url);
  } catch {
    return false;
  }
}

/** Whether an answer to a read outside the manifest may be shown and kept: a list
 *  of the library must be that list, anything else is the caller's to judge. */
export function isAnswerTo(url: string, body: ArrayBuffer): boolean {
  return !/^\/api\/(books|tree|contents\/|speech\/)/.test(url) ||
    isBodyOf({ hash: "", kind: "list", url }, body);
}

// Whether an answer is the body that a manifest entry names. A captive portal,
// a proxy or an old server answers 200 with something else, and a body is kept
// for as long as its hash is listed.

import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/** Kinds whose hash is the digest of the bytes themselves. */
const DIGESTED = new Set(["marks", "asset", "cover", "backdrop", "card-backdrop"]);

interface Named {
  readonly hash: string;
  readonly kind: string;
}

function hasList(value: object, key: string): boolean {
  return Array.isArray((value as Record<string, unknown>)[key]);
}

function hasShape(kind: string, value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  switch (kind) {
    case "text":
      return typeof (value as { content?: unknown }).content === "string";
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

export function isBodyOf({ hash, kind }: Named, body: ArrayBuffer): boolean {
  if (DIGESTED.has(kind) && /^[0-9a-f]{64}$/.test(hash)) {
    return bytesToHex(blake3(new Uint8Array(body))) === hash;
  }
  if (!isJsonBody(kind)) return true;
  try {
    return hasShape(kind, JSON.parse(new TextDecoder().decode(body)));
  } catch {
    return false;
  }
}

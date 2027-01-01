import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export type Value = string | number | null;
export type Row = Record<string, Value>;
export type Statement = readonly [string, ...Value[]];
export interface Env {
  DB: D1Database;
  AUTH: D1Database;
  OBJECTS: R2Bucket;
  HUB: DurableObjectNamespace;
  ASSETS: Fetcher;
  CONTENT: RateLimit;
  WRITES: RateLimit;
  STARTS: RateLimit;
  HAWK: string;
  PREVIOUS_EDGE_KEY?: string;
  APM_TOKEN_SHA256?: string;
  CARDEA_VERSION?: string;
  CARDEA_V1_PROFILE?: string;
  CARDEA_V1_SEED?: string;
  CARDEA_SEED: string;
  PUBLIC_ORIGIN: string;
  ISSUER: string;
  CLIENT_ID: string;
  PINNED_IDS: string[];
  ALLOWED_SUBJECTS: string[];
  ALLOWED_ORIGINS?: string[];
  KEY_GENERATION: number;
  CAPABILITY_GENERATION: number;
  ACCOUNT_EPOCH: number;
  SESSION_IDLE_DAYS?: number;
  SESSION_MAX_DAYS?: number;
  SPEECH_ENGINE?: boolean;
  KOKORO?: boolean;
  TTS_VOICE?: string;
  END_PHRASES?: Record<string, string>;
}
export const utf8 = (value: string) => new TextEncoder().encode(value);
export const digest = (value: string | Uint8Array) =>
  bytesToHex(blake3(typeof value === "string" ? utf8(value) : value));
export const day = () => Math.floor(Date.now() / 86400000);
export const now = () => Math.floor(Date.now() / 1000);
export const empty = (status = 204, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers });
export const fail = (status: number, message?: string): never => {
  throw message
    ? new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } })
    : empty(status);
};
export const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && !!v && !Array.isArray(v);
export function str(v: unknown) {
  return typeof v === "string" ? v : fail(422);
}
export function time(ts: unknown) {
  return ts == null
    ? Date.now()
    : typeof ts === "number" && Number.isSafeInteger(ts)
      ? Math.min(ts, Date.now())
      : fail(422);
}
export async function body(req: Request, limit = 2097152) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) fail(415);
  if (Number(req.headers.get("content-length")) > limit) fail(413);
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > limit) fail(413);
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return v;
  } catch {
    return fail(400);
  }
}
export async function object(req: Request, limit?: number) {
  const v = await body(req, limit);
  return record(v) ? v : fail(422);
}

export const usage = () => ({ requests: 0, rows_read: 0, rows_written: 0, r2_reads: 0, r2_writes: 0 });
export type Usage = ReturnType<typeof usage>;
export function add(to: Usage, from: Usage) {
  for (const key of ["requests", "rows_read", "rows_written", "r2_reads", "r2_writes"] as const)
    to[key] += from[key];
}
export class Store {
  counts = usage();
  failure?: { error: unknown };
  constructor(
    readonly env: Env,
    readonly ctx: ExecutionContext,
  ) {}
  async batch<T = Row>(items: Statement[], auth = false) {
    const db = auth ? this.env.AUTH : this.env.DB;
    const results = await db.batch<T>(
      items.map(([name, ...args]) => {
        const sql = (auth ? AUTH_SQL : QUERIES)[name] ?? name;
        if (args.some((a) => typeof a === "string" && utf8(a).length > 1500000)) fail(413);
        const stmt = db.prepare(sql);
        return args.length ? stmt.bind(...args) : stmt;
      }),
    );
    for (const { meta } of results) {
      this.counts.rows_read += meta.rows_read;
      this.counts.rows_written += meta.rows_written;
    }
    return results;
  }
  async query<T = Row>(name: string, ...args: Value[]) {
    return (await this.batch<T>([[name, ...args]]))[0]!.results;
  }
  async auth<T = Row>(name: string, ...args: Value[]) {
    return (await this.batch<T>([[name, ...args]], true))[0]!;
  }
  async get(key: string, range?: R2Range) {
    this.counts.r2_reads++;
    return this.env.OBJECTS.get(key, range ? { range } : {});
  }
  async put(key: string, bytes: Uint8Array, mime: string) {
    this.counts.r2_writes++;
    await this.env.OBJECTS.put(key, bytes, { httpMetadata: { contentType: mime } });
  }
  hub(path: string, init: RequestInit = {}) {
    return this.env.HUB.getByName("live").fetch("https://hub.invalid/" + path, init);
  }
  async push(frame: unknown) {
    await this.hub("push", { method: "POST", body: JSON.stringify(frame) });
  }
}

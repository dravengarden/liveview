// Adapted from Columbus grok-sandbox/console/src/hybrid.ts at f7faae0a.
// Cardea v4 hybrid post-quantum signatures (RFC 10073 COMPSIG-MLDSA65-Ed25519-SHA512) in WebCrypto.
// Port of Cardea `workers/credential-verifier/src/hybrid.ts`, reduced to signing and verifying JWS.
// Cloudflare needs the `webcrypto_modern_algorithms` flag for ML-DSA-65.

export const JOSE_ALG = "cardea-mldsa65-ed25519-v1";
/** Cardea's ceiling for assertions, `id+jwt` and `cardea-at+jwt`. */
export const MAX_JWS_BYTES = 12_288;

const KEY_ALG = "ed25519-mldsa65";
const ML_DSA = "ML-DSA-65";
const ML_PUBLIC = 1952;
const ML_SIGNATURE = 3309;
const PUBLIC_KEY_BYTES = ML_PUBLIC + 32;
const SIGNATURE_BYTES = ML_SIGNATURE + 64;
const CONTEXT = "cardea:jws";

const encoder = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const PREFIX = encoder.encode("CompositeAlgorithmSignatures2025");
const LABEL = encoder.encode("COMPSIG-MLDSA65-Ed25519-SHA512");
const PKCS8_ED25519 = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

export type Bytes = Uint8Array<ArrayBuffer>;

// The WebCrypto typings predate ML-DSA; the casts stay in this block.
interface MlDsaParams {
  readonly name: string;
  readonly context?: Uint8Array;
}
const subtle = crypto.subtle as unknown as {
  importKey(
    format: string,
    key: unknown,
    algorithm: MlDsaParams | string,
    extractable: boolean,
    usages: readonly string[],
  ): Promise<CryptoKey>;
  exportKey(format: "jwk", key: CryptoKey): Promise<{ readonly pub?: string; readonly x?: string }>;
  sign(algorithm: MlDsaParams | string, key: CryptoKey, data: Uint8Array): Promise<ArrayBuffer>;
  verify(
    algorithm: MlDsaParams | string,
    key: CryptoKey,
    signature: Uint8Array,
    data: Uint8Array,
  ): Promise<boolean>;
  digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer>;
};
const mlParams: MlDsaParams = { name: ML_DSA, context: LABEL };

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

/** Canonical unpadded base64url, optionally of an exact byte length; null otherwise. */
export function decodeBase64Url(value: unknown, length?: number): Bytes | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/u.test(value) || value.length % 4 === 1) {
    return null;
  }
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return encodeBase64Url(bytes) === value && (length === undefined || bytes.length === length) ? bytes : null;
}

function concat(...parts: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * JSON with duplicate object keys refused at every depth: two parsers must never read different
 * claims out of one signed payload.
 */
export function parseStrictJson(input: string): unknown {
  const value: unknown = JSON.parse(input);
  // `JSON.parse` has accepted the text, so a small scanner over its tokens is enough.
  const token = /"(?:[^"\\]|\\.)*"|[{}[\]:,]/gu;
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  for (const [text] of input.matchAll(token)) {
    const keys = stack.at(-1);
    if (text === "{") {
      stack.push(new Set());
      expectKey = true;
    } else if (text === "[") {
      stack.push(null);
      expectKey = false;
    } else if (text === "}" || text === "]") {
      stack.pop();
      expectKey = false;
    } else if (text === ",") {
      expectKey = keys instanceof Set;
    } else if (text.startsWith('"') && expectKey && keys instanceof Set) {
      const key = JSON.parse(text) as string;
      if (keys.has(key)) throw new Error("duplicate_json_key");
      keys.add(key);
      expectKey = false;
    }
  }
  return value;
}

export function parseStrictJsonBytes(bytes: Uint8Array): unknown {
  return parseStrictJson(strictUtf8.decode(bytes));
}

export function isClosedObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

/** M' = Prefix || Label || u8(len(ctx)) || ctx || SHA-512(M). */
async function representative(message: Uint8Array): Promise<Bytes> {
  const context = encoder.encode(CONTEXT);
  return concat(
    PREFIX,
    LABEL,
    Uint8Array.of(context.length),
    context,
    new Uint8Array(await subtle.digest("SHA-512", message)),
  );
}

/** key_id = b64url(SHA-256(LP("cardea-key-v1") || LP(alg) || LP(pub))), LP = u32be length prefix. */
export async function keyId(publicKey: Uint8Array, alg = KEY_ALG): Promise<string> {
  const framed = [encoder.encode("cardea-key-v1"), encoder.encode(alg), publicKey].flatMap((part) => {
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, part.length);
    return [length, part];
  });
  return encodeBase64Url(new Uint8Array(await subtle.digest("SHA-256", concat(...framed))));
}

// WebCrypto's Ed25519 is not RFC 8032 verify_strict: it accepts small-order keys. Little-endian.
const hexBytes = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../gu) ?? [], (byte) => Number.parseInt(byte, 16));
const FIELD_PRIME = hexBytes(`ed${"ff".repeat(30)}7f`);
const GROUP_ORDER = hexBytes(`edd3f55c1a631258d69cf7a2def9de14${"00".repeat(15)}10`);
const SMALL_ORDER_Y = new Set([
  `01${"00".repeat(31)}`,
  `ec${"ff".repeat(30)}7f`,
  "00".repeat(32),
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
]);

function lessThan(a: Uint8Array, b: Uint8Array): boolean {
  for (let i = 31; i >= 0; i -= 1) {
    const [x = 0, y = 0] = [a[i], b[i]];
    if (x !== y) return x < y;
  }
  return false;
}

function strictPoint(encoded: Uint8Array): boolean {
  const y = Uint8Array.from(encoded);
  y[31] = (y[31] ?? 0) & 0x7f;
  const hex = Array.from(y, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return encoded.length === 32 && lessThan(y, FIELD_PRIME) && !SMALL_ORDER_Y.has(hex);
}

export interface SigningKey {
  readonly kid: string;
  readonly publicKey: Bytes;
  readonly ml: CryptoKey;
  readonly ed: CryptoKey;
}

export interface VerifyKey {
  readonly kid: string;
  readonly publicKey: Uint8Array;
}

export async function importEd(value: unknown) {
  const seed = decodeBase64Url(value, 32);
  if (!seed?.some(Boolean)) throw new Error("invalid_principal_key");
  const pkcs8 = concat(PKCS8_ED25519, seed);
  const ed = await subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
  const pub = decodeBase64Url((await subtle.exportKey("jwk", ed)).x, 32);
  if (!pub) throw new Error("invalid_principal_key");
  return { kid: await keyId(pub, "eddsa-ed25519"), ed };
}

/** Imports the 64-byte seed (`xi || sk_e`, 128 hex digits) that Cardea exports for an app. */
export async function importSeed(hex: string): Promise<SigningKey> {
  if (!/^[0-9a-f]{128}$/iu.test(hex)) throw new Error("invalid_principal_key");
  const xi = hexBytes(hex.slice(0, 64));
  const ed25519Seed = hexBytes(hex.slice(64));
  if (hex.slice(0, 64) === hex.slice(64) || !xi.some(Boolean) || !ed25519Seed.some(Boolean)) {
    throw new Error("invalid_principal_key");
  }
  const importMl = async (extractable: boolean): Promise<CryptoKey> => {
    try {
      const jwk = { kty: "AKP", alg: ML_DSA, priv: encodeBase64Url(xi) };
      return await subtle.importKey("jwk", jwk, { name: ML_DSA }, extractable, ["sign"]);
    } catch {
      // Node wants `pub` in the JWK; its raw-seed format imports the same key.
      return subtle.importKey("raw-seed", xi, { name: ML_DSA }, extractable, ["sign"]);
    }
  };
  const pkcs8 = concat(PKCS8_ED25519, ed25519Seed);
  const importEd = (extractable: boolean): Promise<CryptoKey> =>
    subtle.importKey("pkcs8", pkcs8, "Ed25519", extractable, ["sign"]);
  const mlPublic = decodeBase64Url((await subtle.exportKey("jwk", await importMl(true))).pub, ML_PUBLIC);
  const edPublic = decodeBase64Url((await subtle.exportKey("jwk", await importEd(true))).x, 32);
  if (mlPublic === null || edPublic === null) throw new Error("invalid_principal_key");
  const publicKey = concat(mlPublic, edPublic);
  return {
    kid: await keyId(publicKey),
    publicKey,
    ml: await importMl(false),
    ed: await importEd(false),
  };
}

export async function signJws(key: SigningKey, typ: string, claims: unknown): Promise<string> {
  const part = (value: unknown): string => encodeBase64Url(encoder.encode(JSON.stringify(value)));
  const input = `${part({ alg: JOSE_ALG, kid: key.kid, typ })}.${part(claims)}`;
  const message = await representative(encoder.encode(input));
  const signature = concat(
    new Uint8Array(await subtle.sign(mlParams, key.ml, message)),
    new Uint8Array(await subtle.sign("Ed25519", key.ed, message)),
  );
  const token = `${input}.${encodeBase64Url(signature)}`;
  if (token.length > MAX_JWS_BYTES) throw new Error("jws_too_large");
  return token;
}

export async function verifySignature(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  const mlPublic = publicKey.slice(0, ML_PUBLIC);
  const edPublic = publicKey.slice(ML_PUBLIC);
  const edSignature = signature.slice(ML_SIGNATURE);
  const strict =
    strictPoint(edPublic) &&
    strictPoint(edSignature.subarray(0, 32)) &&
    lessThan(edSignature.subarray(32), GROUP_ORDER);
  const m = await representative(message);
  // Both halves are always checked, so a failure does not say which one was wrong.
  const [ml, ed] = await Promise.all([
    subtle
      .importKey("raw-public", mlPublic, { name: ML_DSA }, false, ["verify"])
      .then((key) => subtle.verify(mlParams, key, signature.slice(0, ML_SIGNATURE), m))
      .catch(() => false),
    subtle
      .importKey("raw", edPublic, "Ed25519", false, ["verify"])
      .then((key) => subtle.verify("Ed25519", key, edSignature, m))
      .catch(() => false),
  ]);
  return strict && ml && ed;
}

/** The claims of a token signed by one of `keys`, whose `kid` must be the digest of its key. */
export async function verifyJws(token: string, typ: string, keys: readonly VerifyKey[]): Promise<unknown> {
  const parts = token.split(".");
  const header = decodeBase64Url(parts[0]);
  const payload = decodeBase64Url(parts[1]);
  const signature = decodeBase64Url(parts[2], SIGNATURE_BYTES);
  if (
    token.length > MAX_JWS_BYTES ||
    parts.length !== 3 ||
    header === null ||
    payload === null ||
    signature === null
  ) {
    throw new Error("invalid_jws");
  }
  const fields = parseStrictJsonBytes(header);
  if (!isClosedObject(fields, ["alg", "kid", "typ"]) || fields["alg"] !== JOSE_ALG || fields["typ"] !== typ) {
    throw new Error("invalid_jws_header");
  }
  const key = keys.find(({ kid }) => kid === fields["kid"]);
  if (
    key === undefined ||
    key.publicKey.length !== PUBLIC_KEY_BYTES ||
    (await keyId(key.publicKey)) !== key.kid
  ) {
    throw new Error("unknown_jws_key");
  }
  const signed = encoder.encode(`${parts[0]}.${parts[1]}`);
  if (!(await verifySignature(key.publicKey, signed, signature))) {
    throw new Error("invalid_jws_signature");
  }
  return parseStrictJsonBytes(payload);
}

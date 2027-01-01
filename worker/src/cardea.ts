import {
  decodeBase64Url,
  encodeBase64Url,
  importSeed,
  importEd,
  parseStrictJson,
  MAX_JWS_BYTES,
  signJws,
  verifyJws,
  isClosedObject,
  JOSE_ALG,
  keyId,
  parseStrictJsonBytes,
  type VerifyKey,
} from "./hybrid.ts";
import { record, now, utf8, type Env } from "./store.ts";

const prefix = "urn:ietf:params:oauth:request_uri:";
export const random = (n = 32) => encodeBase64Url(crypto.getRandomValues(new Uint8Array(n)));
export const hash = async (value: string) =>
  encodeBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(value))));
const escape = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
export class Failure extends Error {}
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Failure("refused");
}
// Match the server's URL round trip, including the implicit slash for bare origins.
export function validIssuer(value: unknown): value is string {
  if (typeof value !== "string" || !/^https:\/\/[!-~]+$/.test(value) || /[?#]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password && (url.href === value || url.origin === value);
  } catch {
    return false;
  }
}
const profiles = new WeakMap<Env, ReturnType<typeof parseProfile>>();
export function profile(env: Env) {
  // Worker bindings are immutable for the lifetime of an environment.
  if (env.CARDEA_VERSION === undefined || env.CARDEA_VERSION === "v4") return null;
  const cached = profiles.get(env);
  if (cached) return cached;
  const selected = parseProfile(env);
  profiles.set(env, selected);
  return selected;
}
function parseProfile(env: Env) {
  requireValid(env.CARDEA_VERSION === "v1" && typeof env.CARDEA_V1_PROFILE === "string");
  const p = parseStrictJson(env.CARDEA_V1_PROFILE);
  requireValid(
    isClosedObject(p, ["issuer", "principal_id", "kid", "callback_uri", "subject", "id_token_key_ids"]) &&
      validIssuer(p.issuer) &&
      typeof p.principal_id === "string" &&
      decodeBase64Url(p.principal_id, 16) &&
      typeof p.kid === "string" &&
      decodeBase64Url(p.kid, 32) &&
      env.PUBLIC_ORIGIN.startsWith("https://") &&
      new URL(env.PUBLIC_ORIGIN).origin === env.PUBLIC_ORIGIN &&
      p.callback_uri === env.PUBLIC_ORIGIN + "/auth/callback" &&
      typeof p.subject === "string" &&
      /^[!-~]{1,256}$/.test(p.subject) &&
      Array.isArray(p.id_token_key_ids) &&
      p.id_token_key_ids.length >= 1 &&
      p.id_token_key_ids.length <= 4 &&
      p.id_token_key_ids.every((id) => decodeBase64Url(id, 32)),
  );
  return {
    issuer: p.issuer,
    client: p.principal_id,
    kid: p.kid,
    subject: p.subject,
    pins: p.id_token_key_ids.map(String),
  };
}
type Profile = NonNullable<ReturnType<typeof profile>>;
export async function assertion(
  p: Pick<Profile, "issuer" | "client" | "kid">,
  seed: unknown,
  t: number,
  jti: string,
) {
  const key = await importEd(seed);
  requireValid(key.kid === p.kid);
  const part = (v: unknown) => encodeBase64Url(utf8(JSON.stringify(v)));
  const input =
    part({ alg: "EdDSA", kid: p.kid, typ: "client-authentication+jwt" }) +
    "." +
    part({
      aud: p.issuer,
      exp: t + 60,
      iat: t,
      iss: p.client,
      jti,
      sub: p.client,
    });
  return (
    input + "." + encodeBase64Url(new Uint8Array(await crypto.subtle.sign("Ed25519", key.ed, utf8(input))))
  );
}
export async function verifyIdentity(
  p: Pick<Profile, "issuer" | "client" | "subject" | "pins">,
  token: string,
  set: unknown,
  nonce: string,
  started: number,
  t: number,
) {
  requireValid(token.length <= MAX_JWS_BYTES && record(set) && Array.isArray(set.keys));
  const parts = token.split(".");
  const [h, b, sig] = parts.map((v) => decodeBase64Url(v));
  requireValid(parts.length === 3 && h && b && sig);
  const header = parseStrictJsonBytes(h);
  requireValid(
    isClosedObject(header, ["kid", "alg", "typ"]) &&
      header.typ === "JWT" &&
      header.alg === "RS256" &&
      typeof header.kid === "string" &&
      p.pins.includes(header.kid),
  );
  const seen = new Set<string>();
  let selected: JsonWebKey | undefined;
  for (const k of set.keys) {
    requireValid(record(k) && typeof k.kty === "string");
    if (
      k.kty !== "RSA" ||
      k.crv !== undefined ||
      (k.alg !== undefined && k.alg !== "RS256") ||
      (k.use !== undefined && k.use !== "sig")
    )
      continue;
    const n = decodeBase64Url(k.n);
    requireValid(
      k.alg === "RS256" &&
        k.use === "sig" &&
        typeof k.n === "string" &&
        n &&
        n.length >= 256 &&
        n.length <= 512 &&
        n[0] &&
        (n.length > 256 || n[0] >= 128) &&
        n[n.length - 1]! % 2 === 1 &&
        k.e === "AQAB" &&
        typeof k.kid === "string" &&
        k.kid === (await hash(JSON.stringify({ e: k.e, kty: "RSA", n: k.n }))) &&
        p.pins.includes(k.kid) &&
        !seen.has(k.kid),
    );
    seen.add(k.kid);
    if (k.kid === header.kid) selected = { kty: "RSA", n: k.n, e: k.e };
  }
  requireValid(selected);
  const name = "RSASSA-PKCS1-v1_5";
  const key = await crypto.subtle.importKey("jwk", selected, { name, hash: "SHA-256" }, false, ["verify"]);
  requireValid(await crypto.subtle.verify(name, key, sig, utf8(parts[0] + "." + parts[1])));
  const c = parseStrictJsonBytes(b);
  requireValid(
    record(c) &&
      c.iss === p.issuer &&
      c.aud === p.client &&
      (c.azp === undefined || c.azp === p.client) &&
      c.sub === p.subject &&
      c.nonce === nonce,
  );
  const { iat, auth_time, exp } = c;
  requireValid(
    typeof iat === "number" &&
      typeof auth_time === "number" &&
      typeof exp === "number" &&
      [iat, exp, auth_time].every(Number.isSafeInteger) &&
      auth_time >= 0 &&
      auth_time <= iat &&
      auth_time > iat - 60 &&
      auth_time >= started - 10 &&
      iat <= t + 10 &&
      exp > iat &&
      exp > t &&
      exp <= iat + 300,
  );
}

async function send(env: Env, p: Profile | null, path: string, fields?: Record<string, string>) {
  const url = (p ? p.issuer.replace(/\/+$/, "") : env.ISSUER) + "/" + path;
  requireValid(url.startsWith("https://"));
  const init: RequestInit = {
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  };
  if (fields) {
    const client = p?.client ?? env.CLIENT_ID;
    const form = Object.entries({
      ...fields,
      client_id: client,
      redirect_uri: env.PUBLIC_ORIGIN + "/auth/callback",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    })
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => k + "=" + escape(v))
      .join("&");
    const t = now();
    const signed = p
      ? await assertion(p, env.CARDEA_V1_SEED, t, random(16))
      : await signJws(await importSeed(env.CARDEA_SEED), "cardea-assertion+jwt", {
          account_epoch: env.ACCOUNT_EPOCH,
          aud: url,
          body_digest: await hash(form),
          capability_generation: env.CAPABILITY_GENERATION,
          exp: t + 60,
          htm: "POST",
          htu: url,
          iat: t,
          iss: client,
          jti: random(16),
          key_generation: env.KEY_GENERATION,
          sub: client,
        });
    init.method = "POST";
    init.headers = { "content-type": "application/x-www-form-urlencoded" };
    init.body = form + "&client_assertion=" + signed;
  }
  const res = await fetch(url, init);
  if (res.status === 429 && path === "par") throw new Failure("busy");
  if (res.status >= 500) throw new Failure("unavailable");
  requireValid(
    res.ok &&
      (!p || /^application\/(json|jwk-set\+json)(?:;|$)/i.test(res.headers.get("content-type") ?? "")),
  );
  const bytes = new Uint8Array(65536);
  let length = 0;
  if (res.body)
    for await (const chunk of res.body) {
      requireValid(length + chunk.length <= bytes.length);
      bytes.set(chunk, length);
      length += chunk.length;
    }
  try {
    return parseStrictJsonBytes(bytes.subarray(0, length));
  } catch {
    throw new Failure("refused");
  }
}
export async function start(env: Env, state: string, nonce: string, verifier: string) {
  const p = profile(env);
  const v = await send(env, p, "par", {
    response_type: "code",
    scope: "openid",
    code_challenge_method: "S256",
    code_challenge: await hash(verifier),
    nonce,
    state,
  });
  requireValid(
    record(v) &&
      (p || isClosedObject(v, ["request_uri", "expires_in"])) &&
      typeof v.request_uri === "string" &&
      v.request_uri.startsWith(prefix) &&
      typeof v.expires_in === "number" &&
      Number.isInteger(v.expires_in) &&
      v.expires_in > 0 &&
      v.expires_in <= 300,
  );
  const id = v.request_uri.slice(prefix.length);
  requireValid(decodeBase64Url(id, 32));
  return {
    id,
    url:
      (p ? p.issuer.replace(/\/+$/, "") : env.ISSUER) +
      "/authorize?client_id=" +
      escape(p?.client ?? env.CLIENT_ID) +
      "&request_uri=" +
      escape(v.request_uri),
  };
}
export interface SignIn {
  nonce: string;
  verifier: string;
  request_id: string;
  return_to: string;
  app_challenge: string | null;
  app_state: string | null;
  created_at: number;
}
export async function approve(env: Env, code: string, row: SignIn) {
  requireValid(decodeBase64Url(code, 32));
  const p = profile(env);
  const tokens = await send(env, p, "token", {
    code,
    grant_type: "authorization_code",
    code_verifier: row.verifier,
  });
  if (p) {
    requireValid(
      record(tokens) &&
        tokens.token_type === "Bearer" &&
        tokens.scope === "openid" &&
        tokens.expires_in === 300 &&
        typeof tokens.access_token === "string" &&
        tokens.access_token.length &&
        typeof tokens.id_token === "string",
    );
    await verifyIdentity(p, tokens.id_token, await send(env, p, "jwks"), row.nonce, row.created_at, now());
    return [p.subject, row.request_id, await hash(tokens.id_token)] as const;
  }
  requireValid(
    isClosedObject(tokens, ["access_token", "token_type", "expires_in", "id_token"]) &&
      tokens.token_type === "PoP" &&
      tokens.expires_in === 300 &&
      typeof tokens.id_token === "string",
  );
  const set = await send(env, p, "jwks");
  requireValid(
    isClosedObject(set, ["keys"]) && Array.isArray(set.keys) && set.keys.length >= 1 && set.keys.length <= 2,
  );
  const keys: VerifyKey[] = [];
  for (const jwk of set.keys) {
    requireValid(
      isClosedObject(jwk, ["kid", "kty", "alg", "use", "pub"]) &&
        jwk.kty === "AKP" &&
        jwk.alg === JOSE_ALG &&
        jwk.use === "sig",
    );
    const pub = decodeBase64Url(jwk.pub, 1984);
    requireValid(
      pub &&
        (await keyId(pub)) === jwk.kid &&
        typeof jwk.kid === "string" &&
        env.PINNED_IDS.includes(jwk.kid),
    );
    for (const k of keys)
      requireValid(
        encodeBase64Url(pub.slice(0, 1952)) !== encodeBase64Url(k.publicKey.slice(0, 1952)) &&
          encodeBase64Url(pub.slice(1952)) !== encodeBase64Url(k.publicKey.slice(1952)),
      );
    keys.push({ kid: jwk.kid, publicKey: pub });
  }
  const c = await verifyJws(tokens.id_token, "id+jwt", keys).catch(() => {
    throw new Failure("refused");
  });
  requireValid(
    isClosedObject(c, [
      "iss",
      "aud",
      "sub",
      "iat",
      "exp",
      "auth_time",
      "nonce",
      "receipt_jti",
      "request_id",
    ]) &&
      c.iss === env.ISSUER &&
      c.aud === env.CLIENT_ID &&
      typeof c.sub === "string" &&
      env.ALLOWED_SUBJECTS.includes(c.sub) &&
      c.nonce === row.nonce &&
      c.request_id === row.request_id &&
      typeof c.receipt_jti === "string" &&
      decodeBase64Url(c.receipt_jti, 16),
  );
  const { iat, exp, auth_time } = c;
  requireValid(
    typeof iat === "number" &&
      typeof exp === "number" &&
      typeof auth_time === "number" &&
      [iat, exp, auth_time].every(Number.isSafeInteger) &&
      iat <= now() + 10 &&
      exp > now() &&
      exp > iat &&
      exp - iat <= 300 &&
      auth_time <= iat &&
      auth_time + 10 >= row.created_at,
  );
  return [c.sub, row.request_id, c.receipt_jti] as const;
}

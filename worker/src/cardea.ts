import {
  decodeBase64Url,
  encodeBase64Url,
  importSeed,
  signJws,
  verifyJws,
  isClosedObject,
  JOSE_ALG,
  keyId,
  parseStrictJsonBytes,
  type VerifyKey,
} from "./hybrid.ts";
import { now, utf8, type Env } from "./store.ts";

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
async function send(env: Env, path: string, fields?: Record<string, string>) {
  const url = env.ISSUER + "/" + path;
  requireValid(url.startsWith("https://"));
  const init: RequestInit = { redirect: "manual", signal: AbortSignal.timeout(10000) };
  if (fields) {
    const client = env.CLIENT_ID;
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
    const assertion = await signJws(await importSeed(env.CARDEA_SEED), "cardea-assertion+jwt", {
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
    init.body = form + "&client_assertion=" + assertion;
  }
  const res = await fetch(url, init);
  if (res.status === 429 && path === "par") throw new Failure("busy");
  if (res.status >= 500) throw new Failure("unavailable");
  requireValid(res.ok);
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
  const v = await send(env, "par", {
    response_type: "code",
    scope: "openid",
    code_challenge_method: "S256",
    code_challenge: await hash(verifier),
    nonce,
    state,
  });
  requireValid(
    isClosedObject(v, ["request_uri", "expires_in"]) &&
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
      env.ISSUER + "/authorize?client_id=" + escape(env.CLIENT_ID) + "&request_uri=" + escape(v.request_uri),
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
  const tokens = await send(env, "token", {
    code,
    grant_type: "authorization_code",
    code_verifier: row.verifier,
  });
  requireValid(
    isClosedObject(tokens, ["access_token", "token_type", "expires_in", "id_token"]) &&
      tokens.token_type === "PoP" &&
      tokens.expires_in === 300 &&
      typeof tokens.id_token === "string",
  );
  const set = await send(env, "jwks");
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

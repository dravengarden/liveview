// Local workerd issuer. Only the test harness has the throwaway RSA key.
import { hash } from "../src/cardea.ts";
import { decodeBase64Url, encodeBase64Url, parseStrictJsonBytes } from "../src/hybrid.ts";
import { now, record, utf8 } from "../src/store.ts";

export const issuerV1 = "https://cardea.example.org/oidc/v1";
export const principal = "AQEBAQEBAQEBAQEBAQEBAQ";
export const origin = "https://reader.example.org";
export async function registration() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 3072,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const kid = await hash(JSON.stringify({ e: jwk.e, kty: "RSA", n: jwk.n }));
  return { TEST_RSA: JSON.stringify(jwk), TEST_PIN: kid };
}

const pending = new Map<string, URLSearchParams>();
const seen = new Set<string>();
export async function respond(req: Request, env: { TEST_RSA: string; TEST_PIN: string }) {
  const url = new URL(req.url);
  const rsa: JsonWebKey = JSON.parse(env.TEST_RSA);
  const kid = env.TEST_PIN;
  if (url.pathname === "/oidc/v1/jwks")
    return Response.json({ keys: [{ kty: "RSA", alg: "RS256", use: "sig", kid, e: rsa.e, n: rsa.n }] });
  const form = new URLSearchParams(await req.text());
  const [h, p, s] = form.get("client_assertion")!.split(".");
  const claims = parseStrictJsonBytes(decodeBase64Url(p)!);
  const header = parseStrictJsonBytes(decodeBase64Url(h)!);
  const key = await crypto.subtle.importKey(
    "raw",
    decodeBase64Url("6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw")!,
    "Ed25519",
    false,
    ["verify"],
  );
  const refuse = () => new Response(null, { status: 400 });
  if (
    !record(header) ||
    header.alg !== "EdDSA" ||
    header.typ !== "client-authentication+jwt" ||
    !(await crypto.subtle.verify("Ed25519", key, decodeBase64Url(s)!, utf8(h + "." + p))) ||
    !record(claims) ||
    claims.iss !== principal ||
    claims.sub !== principal ||
    claims.aud !== issuerV1 ||
    typeof claims.iat !== "number" ||
    Math.abs(claims.iat - now()) > 10 ||
    claims.exp !== claims.iat + 60 ||
    typeof claims.jti !== "string" ||
    seen.has(claims.jti) ||
    form.get("client_id") !== principal ||
    form.get("redirect_uri") !== origin + "/auth/callback" ||
    form.get("client_assertion_type") !== "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"
  )
    return refuse();
  seen.add(claims.jti);
  if (url.pathname === "/oidc/v1/par") {
    const state = form.get("state");
    if (
      !state ||
      !form.get("nonce") ||
      form.get("response_type") !== "code" ||
      form.get("scope") !== "openid" ||
      form.get("code_challenge_method") !== "S256"
    )
      return refuse();
    pending.set(state, form);
    return Response.json(
      { request_uri: "urn:ietf:params:oauth:request_uri:" + state, expires_in: 300, extra: true },
      { status: 201 },
    );
  }
  const code = form.get("code")!;
  const tx = pending.get(code);
  if (
    url.pathname !== "/oidc/v1/token" ||
    !tx ||
    form.get("grant_type") !== "authorization_code" ||
    tx.get("code_challenge") !== (await hash(form.get("code_verifier")!))
  )
    return refuse();
  pending.delete(code);
  const part = (data: unknown) => encodeBase64Url(utf8(JSON.stringify(data)));
  const input =
    part({ kid, alg: "RS256", typ: "JWT" }) +
    "." +
    part({
      iss: issuerV1,
      aud: principal,
      nonce: tx.get("nonce"),
      sub: "owner",
      iat: now(),
      auth_time: now(),
      exp: now() + 300,
    });
  const signing = await crypto.subtle.importKey(
    "jwk",
    rsa,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signing, utf8(input));
  return Response.json({
    id_token: input + "." + encodeBase64Url(new Uint8Array(sig)),
    access_token: "discard",
    scope: "openid",
    token_type: "Bearer",
    expires_in: 300,
    extra: true,
  });
}
export default {
  fetch(req: Request, env: Parameters<typeof respond>[1]) {
    if (!req.url.startsWith(issuerV1 + "/")) return new Response(null, { status: 404 });
    return respond(req, env);
  },
};

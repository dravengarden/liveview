import vectors from "../../src/auth/testdata/hybrid-v1.json";
import {
  verifySignature,
  decodeBase64Url,
  importSeed,
  verifyJws,
  encodeBase64Url,
  JOSE_ALG,
  signJws,
} from "../src/hybrid.ts";
import { hash, random } from "../src/cardea.ts";
import { now, record } from "../src/store.ts";

const pending = new Map<string, { nonce: string; challenge: string }>();
export default {
  async fetch(req: Request, env: Record<string, string>) {
    const vector = vectors.signatures[0]!;
    const key = decodeBase64Url(vectors.keys[0]!.pub)!,
      message = decodeBase64Url(vector.message)!,
      signature = decodeBase64Url(vector.signature)!;
    if (!(await verifySignature(key, message, signature))) throw Error("C1 vector rejected");
    signature[0] = signature[0]! ^ 1;
    if (await verifySignature(key, message, signature)) throw Error("changed signature accepted");
    const client = await importSeed(env.CARDEA_SEED!);
    const issuer = await importSeed(env.ISSUER_SEED!);
    if (issuer.kid !== env.ISSUER_KID || client.kid !== env.CLIENT_KID) throw Error("C1 vector mismatch");
    if (req.url.endsWith("/jwks"))
      return Response.json({
        keys: [
          { kid: issuer.kid, kty: "AKP", use: "sig", alg: JOSE_ALG, pub: encodeBase64Url(issuer.publicKey) },
        ],
      });
    const [form, token] = (await req.text()).split("&client_assertion=");
    const claims = await verifyJws(token!, "cardea-assertion+jwt", [client]);
    if (
      !record(claims) ||
      claims.body_digest !== (await hash(form!)) ||
      claims.aud !== req.url ||
      claims.iss !== env.CLIENT_ID ||
      claims.htm !== "POST"
    )
      return new Response(null, { status: 400 });
    const fields = new URLSearchParams(form);
    if (req.url.endsWith("/par")) {
      const state = fields.get("state")!;
      pending.set(state, { nonce: fields.get("nonce")!, challenge: fields.get("code_challenge")! });
      return Response.json({ request_uri: "urn:ietf:params:oauth:request_uri:" + state, expires_in: 300 });
    }
    const code = fields.get("code")!;
    const approval = pending.get(code);
    if (!approval || (await hash(fields.get("code_verifier")!)) !== approval.challenge)
      return new Response(null, { status: 400 });
    pending.delete(code);
    const id_token = await signJws(issuer, "id+jwt", {
      iss: env.ISSUER,
      aud: env.CLIENT_ID,
      sub: "reader",
      nonce: approval.nonce,
      request_id: code,
      auth_time: now(),
      iat: now(),
      exp: now() + 300,
      receipt_jti: random(16),
    });
    return Response.json({ id_token, token_type: "PoP", expires_in: 300, access_token: "unused" });
  },
};

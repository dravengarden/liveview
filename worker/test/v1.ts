import assert from "node:assert/strict";
import { local } from "../local.ts";
import { schema } from "../import.ts";
import { validIssuer, hash, random, assertion, verifyIdentity } from "../src/cardea.ts";
import { now } from "../src/store.ts";
import v from "../../src/auth/testdata/oidc-v1.json";
import { issuerV1, origin, principal, registration } from "./oidc.ts";

const seed = Buffer.alloc(32, 7).toString("base64url");
async function vectors() {
  for (const value of v.issuers.accept) assert.ok(validIssuer(value), value);
  for (const value of v.issuers.reject) assert.ok(!validIssuer(value), value);
  const key = { issuer: issuerV1, client: principal, kid: v.kid };
  assert.equal(await assertion(key, seed, 1000, Buffer.alloc(16, 2).toString("base64url")), v.assertion);
  await assert.rejects(assertion(key, random(), 1000, random(16)));
  const pins = [v.jwks.keys[1]!.kid!];
  const check = (token: string, set: unknown = v.jwks, ids = pins) =>
    verifyIdentity(
      { issuer: issuerV1, client: principal, subject: "operator", pins: ids },
      token,
      set,
      "nonce",
      1000,
      1010,
    );
  await check(v.valid);
  for (const token of v.invalid) await assert.rejects(check(token));
  await assert.rejects(check(v.valid, v.jwks, [random()]));
  for (const field of ["kid", "kty", "n", "alg", "use", "e"])
    await assert.rejects(check(v.valid, { keys: [{ ...v.jwks.keys[1], [field]: "wrong" }] }));
}

export async function v1(dir: string, bindings: Record<string, string | number | string[]>) {
  await vectors();
  const build = await Bun.build({ entrypoints: ["test/oidc-worker.ts"], target: "browser" });
  if (!build.success) throw new AggregateError(build.logs);
  const issuer = await build.outputs[0]!.text();
  const rsa = await registration();
  const edge = String(bindings.HAWK).slice(0, 16);
  const old = edge + random(20);
  const profile = {
    issuer: issuerV1,
    principal_id: principal,
    kid: v.kid,
    callback_uri: origin + "/auth/callback",
    subject: "owner",
    id_token_key_ids: [rsa.TEST_PIN],
  };
  const staged = {
    ...bindings,
    ...rsa,
    ALLOWED_SUBJECTS: ["owner"],
    CARDEA_V1_PROFILE: JSON.stringify(profile),
    CARDEA_V1_SEED: seed,
  };
  const active = { ...staged, CARDEA_VERSION: "v1" };
  const persist = dir + "/v1";
  const signedIn = async (base: string, token: string) => {
    const res = await fetch(base + "/auth/session", { headers: { authorization: "Bearer " + token } });
    assert.equal(res.status, 200);
    return ((await res.json()) as { signed_in: boolean }).signed_in;
  };
  const mf = local(active, persist, issuer);
  let token: string;
  try {
    const db = await mf.getD1Database("AUTH");
    await schema(db, true);
    await db
      .prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .bind(
        "old",
        await hash(old),
        "owner",
        "app",
        "old",
        "old",
        now(),
        now(),
        now() + 3600,
        now() + 3600,
        null,
      )
      .run();
    const base = (await mf.ready).origin;
    assert.equal(await signedIn(base, old), false);
    const verifier = random(),
      state = random();
    const start = await fetch(base + "/auth/start?challenge=" + (await hash(verifier)) + "&state=" + state, {
      redirect: "manual",
    });
    const to = new URL(start.headers.get("location")!);
    assert.equal(to.origin + to.pathname, issuerV1 + "/authorize");
    assert.equal(to.searchParams.get("client_id"), principal);
    const id = to.searchParams.get("request_uri")!.split(":").at(-1);
    const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
    const callback = async (extra: string) =>
      (
        await fetch(base + "/auth/callback?code=" + id + "&state=" + id + extra, {
          headers: { cookie },
          redirect: "manual",
        })
      ).headers.get("location");
    const iss = "&iss=" + issuerV1;
    for (const bad of ["", "&iss=wrong", iss + iss])
      assert.equal(await callback(bad), "liveview-signin://done?error=refused");
    const back = new URL((await callback(iss))!);
    assert.equal(back.searchParams.get("state"), state);
    const session = await fetch(base + "/auth/app/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: back.searchParams.get("code"), verifier }),
    });
    assert.equal(session.status, 200);
    token = ((await session.json()) as { token: string }).token;
    assert.equal(token.slice(0, 16), edge);
    assert.equal(await signedIn(base, token), true);
    const name = "x-lv-" + edge.toLowerCase();
    const preflight = await fetch(base + "/api/books", {
      method: "OPTIONS",
      headers: { origin: "lvsync://localhost", "access-control-request-headers": name + ",x-lv-wrong" },
    });
    const allowed = preflight.headers.get("access-control-allow-headers")!;
    assert.ok(allowed.includes(name) && !allowed.includes("x-lv-wrong"));
  } finally {
    await mf.dispose();
  }
  const rollback = local(staged, persist);
  try {
    const base = (await rollback.ready).origin;
    assert.equal(await signedIn(base, old), true);
    assert.equal(await signedIn(base, token), false);
  } finally {
    await rollback.dispose();
  }
  for (const [index, change] of [
    { CARDEA_VERSION: "v2" },
    { CARDEA_V1_SEED: random() },
    { CARDEA_V1_PROFILE: JSON.stringify({ ...profile, callback_uri: origin }) },
  ].entries()) {
    const broken = local({ ...active, ...change }, persist, issuer);
    try {
      const res = await fetch((await broken.ready).origin + "/auth/start", {
        redirect: "manual",
        headers: { "cf-connecting-ip": "192.0.2." + (index + 1) },
      });
      assert.equal(res.headers.get("location"), "/?signin=refused");
    } finally {
      await broken.dispose();
    }
  }
  console.log("Cardea v1 vectors, workerd app sign-in and session separation passed");
}

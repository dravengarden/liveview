import { profile, hash, random, start, approve, Failure, type SignIn } from "./cardea.ts";
import { decodeBase64Url, encodeBase64Url } from "./hybrid.ts";
import { empty, fail, object, now, str, type Store, type Env } from "./store.ts";
import { limited } from "./limits.ts";

// Cookies have the same names and scope as the installed C1 clients.
const sessionCookie = "__Host-liveview_session",
  known = "__Host-liveview_known",
  signin = "__Host-liveview_signin";
const cookie = (req: Request, name: string) =>
  req.headers
    .get("cookie")
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(name + "="))
    ?.slice(name.length + 1);
const set = (name: string, value: string, age: number) =>
  name +
  "=" +
  value +
  "; Path=/; Max-Age=" +
  age +
  "; Secure; HttpOnly; SameSite=" +
  (name === sessionCookie ? "Strict" : "Lax");
const answer = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
const idle = (e: Env) => (e.SESSION_IDLE_DAYS ?? 30) * 86400;
const max = (e: Env) => (e.SESSION_MAX_DAYS ?? 90) * 86400;
const token = (e: Env, rest = random(20)) => {
  const prefix = e.HAWK.slice(0, 16);
  if (!decodeBase64Url(prefix, 12) || e.HAWK.length < 43) throw new Failure("unavailable");
  return prefix + rest;
};
// Same rule as `browser_token` in src/auth/mod.rs: every answer to one callback
// carries the same token, in whatever order they arrive.
const browserToken = async (e: Env, id: string) =>
  token(e, encodeBase64Url(decodeBase64Url(await hash("liveview:session:" + id), 32)!.slice(0, 20)));
export function address(req: Request) {
  const ip = req.headers.get("cf-connecting-ip");
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const [first = "", last = ""] = ip.split("::");
  const left = first ? first.split(":") : [];
  const right = last ? last.split(":") : [];
  const parts = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return (
    parts
      .slice(0, 4)
      .map((v) => Number.parseInt(v, 16).toString(16))
      .join(":") + "::/64"
  );
}
interface Session {
  id: string;
  subject: string;
  kind: string;
  idle_until: number;
  expires_at: number;
  seen_at: number;
}
// Keep v4 hashes intact across upgrades and isolate in-flight handoffs too.
const lookup = (env: Env, value: string) => hash(profile(env) ? "liveview:v1:" + value : value);
function allowed(env: Env, subject: string) {
  const p = profile(env);
  return p ? p.subject === subject : env.ALLOWED_SUBJECTS.includes(subject);
}
const cache = new Map<string, { checked: number; session: Session }>();
export async function check(s: Store, req: Request, access: string) {
  const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  const protocol =
    access === "Socket"
      ? req.headers
          .get("sec-websocket-protocol")
          ?.split(",")
          .map((v) => v.trim())
          .find((v) => v.startsWith("lv-session."))
          ?.slice(11)
      : undefined;
  if (
    !bearer &&
    !protocol &&
    (access === "Socket" || !["GET", "HEAD"].includes(req.method)) &&
    req.headers.get("origin") !== s.env.PUBLIC_ORIGIN
  )
    return;
  const value = bearer ?? protocol ?? cookie(req, sessionCookie);
  if (!value || value.length !== 43 || !decodeBase64Url(value, 32)) return;
  const prefix = value.slice(0, 16);
  if (
    !(s.env.HAWK?.length >= 43 && prefix === s.env.HAWK.slice(0, 16)) &&
    !(s.env.PREVIOUS_EDGE_KEY?.length === 16 && prefix === s.env.PREVIOUS_EDGE_KEY)
  )
    return;
  const key = await lookup(s.env, value);
  const t = now();
  const hit = cache.get(key);
  const fresh = access === "Socket" || access === "Public" || new URL(req.url).pathname === "/auth/logout";
  // Telemetry must never look up an unverified token or extend a session.
  if (access === "Ingest" && (!hit || t - hit.checked >= 60)) return;
  const row =
    !fresh && hit && t - hit.checked < 60
      ? hit.session
      : (await s.auth<Session>("session", key, t)).results[0];
  if (!row || Math.min(row.idle_until, row.expires_at) <= t || !allowed(s.env, row.subject)) {
    cache.delete(key);
    return;
  }
  if (!hit || row !== hit.session) {
    if (cache.size >= 2048) cache.clear();
    cache.set(key, { checked: t, session: row });
  }
  if (!["Public", "Ingest", "Socket"].includes(access) && t - row.seen_at >= 3600) {
    await s.auth("touch", row.id, t, t + idle(s.env));
    row.seen_at = t;
    row.idle_until = Math.min(row.expires_at, t + idle(s.env));
  }
  return row;
}
function leave(location: string, ...cookies: string[]) {
  const response = empty(303, {
    location,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  for (const c of cookies) response.headers.append("set-cookie", c);
  return response;
}
const appReturn = "liveview-signin://done?";
function failed(app: boolean, error: unknown, ...cookies: string[]) {
  return leave(
    (app ? appReturn + "error=" : "/?signin=") + (error instanceof Failure ? error.message : "unavailable"),
    ...cookies,
  );
}
// Same rule and numbers as `repeat` in src/auth/mod.rs: a browser that lost the
// answer to its callback gets the same one, once the session exists.
async function repeat(s: Store, id: string, csrf: string, t: number) {
  const row = (await s.auth<{ return_to: string }>("repeated", await lookup(s.env, id), csrf, t - 120))
    .results[0];
  if (!row) throw new Failure("expired");
  const value = await browserToken(s.env, id),
    key = await lookup(s.env, value);
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 750));
    if ((await s.auth("session", key, t)).results[0]) return { value, to: row.return_to };
  }
  throw new Failure("expired");
}
export async function auth(s: Store, req: Request, session?: Session) {
  const { pathname, searchParams: q } = new URL(req.url);
  const e = s.env,
    t = now();
  if (pathname === "/auth/session")
    return answer({
      signed_in: !!session,
      ends_at: session ? Math.min(session.idle_until, session.expires_at) : null,
      public_origin: e.PUBLIC_ORIGIN,
    });
  if (pathname === "/auth/logout") {
    const input = await object(req);
    if (input.everywhere !== undefined && typeof input.everywhere !== "boolean") fail(422);
    if (!session && !input.everywhere) return empty(400);
    const id = input.everywhere ? "" : session!.id;
    const result = id
      ? await s.auth("revoke", id, t)
      : (
          await s.batch(
            [
              ["UPDATE sign_ins SET revoked_at=?1 WHERE revoked_at IS NULL", t],
              ["UPDATE handoffs SET used_at=?1 WHERE used_at IS NULL", t],
              ["UPDATE sessions SET revoked_at=?1 WHERE revoked_at IS NULL", t],
              ["DELETE FROM known_browsers"],
            ],
            true,
          )
        )[2]!;
    cache.clear();
    await s.hub("close", { method: "POST", body: id });
    const response = answer({ ended: result.meta.changes });
    if (session?.kind === "browser") response.headers.append("set-cookie", set(sessionCookie, "", 0));
    return response;
  }
  if (pathname === "/auth/app/session") {
    const input = await object(req, 1024);
    if (!decodeBase64Url(input.code, 32) || !decodeBase64Url(input.verifier, 32))
      return answer({ error: "expired" }, 400);
    const value = token(e);
    const result = await s.auth(
      "redeem",
      await lookup(e, str(input.code)),
      await hash(str(input.verifier)),
      random(12),
      await lookup(e, value),
      t,
      t + idle(e),
      t + max(e),
    );
    return result.meta.changes ? answer({ token: value }) : answer({ error: "expired" }, 400);
  }
  const state = q.get("state");
  if (pathname === "/auth/start") {
    const h = req.headers;
    if (
      (h.get("sec-fetch-mode") ?? "navigate") !== "navigate" ||
      (h.get("sec-fetch-dest") ?? "document") !== "document" ||
      h.get("sec-fetch-site") === "cross-site"
    )
      return empty(403);
    const challenge = q.get("challenge"),
      app = challenge !== null || state !== null;
    if (app && (!decodeBase64Url(challenge, 32) || !decodeBase64Url(state, 32))) return empty(400);
    const client = address(req);
    if (!(await e.STARTS.limit({ key: client })).success) return limited(false);
    const back = q.get("return") ?? "/";
    const path =
      back.length <= 2048 && /^\/(?!\/|auth\/)[\x21-\x7e]*$/.test(back) && !back.includes("\\") ? back : "/";
    const id = random(),
      csrf = random(),
      nonce = random(),
      verifier = random(),
      marker = cookie(req, known);
    try {
      const key = await lookup(e, id);
      const begun = await s.auth(
        "begin",
        key,
        await hash(csrf),
        nonce,
        verifier,
        path,
        challenge,
        state,
        t,
        t + 660,
        client,
        marker ? await hash(marker) : null,
        t - 300,
        4,
        3,
        2,
      );
      if (!begun.meta.changes) throw new Failure("busy");
      const pushed = await start(e, csrf, nonce, verifier);
      if (!(await s.auth("bind_request", key, pushed.id)).meta.changes) throw new Failure("expired");
      return leave(pushed.url, set(signin, (app ? "app." : "") + id, 660));
    } catch (error) {
      if (!(error instanceof Failure)) s.failure = { error };
      return failed(app, error);
    }
  }
  const bound = cookie(req, signin) ?? "",
    app = bound.startsWith("app."),
    id = app ? bound.slice(4) : bound;
  if (!state || !decodeBase64Url(id, 32) || !decodeBase64Url(state, 32))
    return failed(app, new Failure("expired"));
  const cookies = [set(signin, "", 0)];
  try {
    const selected = profile(e);
    if (
      selected &&
      (q.getAll("iss").length !== 1 ||
        q.get("iss") !== selected.issuer ||
        q.getAll("state").length !== 1 ||
        q.getAll("code").length > 1 ||
        q.getAll("error").length > 1)
    )
      throw new Failure("refused");
    const csrf = await hash(state);
    const row = (await s.auth<SignIn>("take", await lookup(e, id), csrf, t)).results[0];
    const code = q.get("code");
    if (!code || q.has("error"))
      throw new Failure(!row ? "expired" : q.get("error") === "access_denied" ? "denied" : "refused");
    let to: string;
    if (!row) {
      const again = await repeat(s, id, csrf, t);
      to = again.to;
      cookies.push(set(sessionCookie, again.value, max(e)));
    } else {
      const approved = await approve(e, code, row);
      to = row.return_to;
      if (row.app_challenge) {
        const handoff = random();
        if (
          !(await s.auth("offer", await lookup(e, handoff), row.app_challenge, ...approved, t + 60)).meta
            .changes
        )
          throw new Failure("refused");
        to = appReturn + "code=" + handoff + "&state=" + row.app_state;
      } else {
        const value = await browserToken(e, id);
        if (
          !(
            await s.auth(
              "open_session",
              random(12),
              await lookup(e, value),
              ...approved,
              t,
              t + idle(e),
              t + max(e),
            )
          ).meta.changes
        )
          throw new Failure("refused");
        cookies.push(set(sessionCookie, value, max(e)));
      }
    }
    const marker = random(),
      age = 400 * 86400;
    if (
      await s.auth("remember", await hash(marker), t + age).catch((error) => {
        s.failure = { error };
        return null;
      })
    )
      cookies.push(set(known, marker, age));
    return leave(to, ...cookies);
  } catch (error) {
    if (!(error instanceof Failure)) s.failure = { error };
    return failed(app, error, ...cookies);
  }
}
export function forget() {
  cache.clear();
}

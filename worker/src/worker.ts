import { hash } from "./cardea.ts";
import { auth, check } from "./auth.ts";
import { admit, limited, refreshBudget } from "./limits.ts";
import { match } from "./routes.ts";
import { Store, body, empty, day, now, utf8, type Env } from "./store.ts";
import { reading } from "./reading.ts";
import { content } from "./content.ts";
import { manifest, conditional } from "./manifest.ts";
import { speech } from "./speech.ts";
import { internal } from "./internal.ts";
export { LiveHub } from "./hub.ts";

function cors(req: Request, env: Env, res: Response) {
  const origin = req.headers.get("origin");
  if (
    origin &&
    ["lvsync://localhost", "tauri://localhost", ...(env.ALLOWED_ORIGINS ?? [])].includes(origin)
  ) {
    res.headers.set("access-control-allow-origin", origin);
    res.headers.append("vary", "Origin");
    res.headers.set(
      "access-control-expose-headers",
      "x-liveview-auth, x-liveview-mode, Retry-After, Date, ETag",
    );
  }
  if (req.method === "OPTIONS") {
    const allowed = ["authorization", "content-type", "if-none-match", "x-liveview-apm-token"];
    const names = (req.headers.get("access-control-request-headers") ?? "")
      .toLowerCase()
      .split(",")
      .map((n) => n.trim());
    res.headers.set(
      "access-control-allow-headers",
      allowed.concat(names.filter((n) => /^x-lv-[a-z0-9_-]{16}$/.test(n))).join(", "),
    );
    res.headers.set("access-control-allow-methods", "GET, POST, PUT");
    res.headers.set("access-control-max-age", "7200");
    res.headers.append("vary", "Access-Control-Request-Headers, Access-Control-Request-Method");
  }
}
async function dispatch(s: Store, req: Request, url: URL, found: ReturnType<typeof match>) {
  if (!found) return empty(404);
  const {
    route: [path, access, methods],
    param,
  } = found;
  const e = s.env;
  if (req.method === "OPTIONS") return empty(200);
  if (!methods.split(" ").includes(req.method === "HEAD" ? "GET" : req.method)) return empty(405);
  if (access === "Shell") return asset(e, param === "/" ? "/index.html" : param, param);
  if (path === "/api/version") return Response.json({ version: VERSION });
  if (access === "Public" && path !== "/auth/session") return auth(s, req);
  const presented = req.headers.get("authorization") ?? "";
  const expected = "Bearer " + e.HAWK;
  const machine =
    !!e.HAWK &&
    e.HAWK.length >= 43 &&
    utf8(presented).length === utf8(expected).length &&
    crypto.subtle.timingSafeEqual(utf8(presented), utf8(expected));
  if (access === "Machine" && !machine) return empty(401, { "cache-control": "no-store" });
  const write = !["GET", "HEAD"].includes(req.method);
  const queued = access === "QueuedWrite" && write;
  const apm =
    access === "Ingest" &&
    e.APM_TOKEN_SHA256 &&
    ((await hash(req.headers.get("x-liveview-apm-token") ?? "")) === e.APM_TOKEN_SHA256 ||
      (presented.startsWith("Bearer ") && (await hash(presented.slice(7))) === e.APM_TOKEN_SHA256));
  const session =
    machine || apm
      ? undefined
      : await check(s, req, access).catch((err) => {
          s.failure = { error: err };
          throw empty(503, { "x-liveview-auth": "unavailable", "cache-control": "no-store" });
        });
  if (!session && !machine && !apm) {
    if (access === "Public") return auth(s, req);
    return empty(queued ? 503 : 401, { "x-liveview-auth": "required", "cache-control": "no-store" });
  }
  const key = session?.id ?? (apm ? "ingest" : "machine");
  if (!(await (write ? e.WRITES : e.CONTENT).limit({ key })).success) return limited(queued);
  if (path === "/auth/session" || path === "/auth/logout") return auth(s, req, session);
  if (path === "/internal/usage" || path === "/internal/revoke") {
    const response = await internal(s, req, url, param);
    if (path === "/internal/usage" && write) refreshBudget();
    return response;
  }
  if (access === "Ingest" && !session) return empty(Array.isArray(await body(req, 262144)) ? 200 : 422);
  const budget = await admit(s);
  try {
    if (path.startsWith("/auth/")) return await auth(s, req, session);
    if (access === "Machine") return await internal(s, req, url, param);
    if (access === "Ingest") return empty(Array.isArray(await body(req, 262144)) ? 200 : 422);
    if (access === "Socket") {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return empty(400);
      const headers = new Headers({
        upgrade: "websocket",
        session: key,
        until: String(session ? Math.min(session.idle_until, session.expires_at) : 0),
      });
      if (
        req.headers
          .get("sec-websocket-protocol")
          ?.split(",")
          .some((v) => v.trim() === "liveview.v1")
      )
        headers.set("protocol", "1");
      return await s.hub("socket", { headers });
    }
    if (path === "/app-dist/manifest.json")
      return (
        conditional(req, APP_VERSION) ??
        Response.json(
          { version: APP_VERSION, files: OTA },
          { headers: { etag: '"' + APP_VERSION + '"', "cache-control": "private, no-cache" } },
        )
      );
    if (path === "/app-dist/{*path}")
      return await asset(e, (BUNDLE.includes(param) ? "/app-bundle/" : "/") + param, path);
    if (/^\/api\/(library|progress|settings)/.test(path)) return await reading(s, req, url);
    if (path.startsWith("/api/speech") || path === "/api/tasks" || path === "/api/audio/{slug}")
      return await speech(s, req, url, param);
    if (/^\/api\/(root|dag|sizes|manifest|pack|contents|tree|books)/.test(path))
      return await manifest(s, req, url, param);
    return await content(s, req, url, param);
  } finally {
    await budget.charge(s);
  }
}
async function asset(e: Env, file: string, path: string) {
  const result = await e.ASSETS.fetch("https://assets.invalid" + file);
  const headers = new Headers(result.headers);
  headers.set(
    "cache-control",
    path.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : path.startsWith("/app-dist/")
        ? "private, no-cache"
        : "no-cache",
  );
  return new Response(result.body, { status: result.status, headers });
}
let requests = 0;
function logFailure(route: string, status: number, error: unknown) {
  // Never use err.name, constructor.name, message or stack. All can include caller data.
  const errorClass =
    error instanceof TypeError
      ? "TypeError"
      : error instanceof SyntaxError
        ? "SyntaxError"
        : error instanceof RangeError
          ? "RangeError"
          : error instanceof DOMException
            ? "DOMException"
            : error instanceof Error
              ? "Error"
              : "Unknown";
  console.error(JSON.stringify({ route, status, errorClass }));
}
export default {
  async fetch(req, env, ctx) {
    const s = new Store(env, ctx);
    const url = new URL(req.url);
    const found = match(url.pathname);
    const count = TEST ? ++requests : 0;
    let res: Response;
    try {
      res = await dispatch(s, req, url, found);
    } catch (err) {
      if (!(err instanceof Response)) s.failure = { error: err };
      res = err instanceof Response ? err : empty(503, { "retry-after": "60", "cache-control": "no-store" });
    }
    if (found && s.failure) logFailure(found.route[0], res.status, s.failure.error);
    if (res.status === 101) return res;
    if (req.method === "HEAD") res = new Response(null, res);
    if (
      !["/api/version", "/auth/start", "/auth/callback", "/auth/app/session", "/auth/session"].includes(
        url.pathname,
      ) &&
      !res.headers.has("cache-control")
    )
      res.headers.set("cache-control", "private");
    res.headers.set("content-security-policy", CSP);
    res.headers.set("x-content-type-options", "nosniff");
    if (TEST) res.headers.set("x-worker-count", String(count));
    if (TEST) res.headers.set("x-measured", JSON.stringify(s.counts));
    cors(req, env, res);
    return res;
  },
  async scheduled(_event, env, ctx) {
    const s = new Store(env, ctx),
      t = now();
    await s.batch(
      [
        ["DELETE FROM handoffs WHERE expires_at<?1", t],
        ["DELETE FROM known_browsers WHERE expires_at<?1", t],
        ["DELETE FROM sign_ins WHERE expires_at<?1", t - 3600],
        ["DELETE FROM sessions WHERE expires_at<?1", t - 3600],
      ],
      true,
    );
    await s.query("DELETE FROM usage_day WHERE abs(day)<?1", day() - 30);
  },
} satisfies ExportedHandler<Env>;

import assert from "node:assert/strict";
import { Cloud } from "../remote.ts";
import { transfer } from "../import.ts";
import { local } from "../local.ts";
import { random } from "../src/cardea.ts";

export async function remoteImport(directory: string, auth: string, omitted: string) {
  const mf = local();
  const db = await mf.getD1Database("DB"),
    sessions = await mf.getD1Database("AUTH");
  const config = {
    account: "fixture",
    content: "books",
    auth: "sessions",
    bucket: "objects",
    token: random(32),
  };
  const objects = new Map<string, Uint8Array>();
  let writes = 0,
    active = 0,
    peak = 0,
    throttle = 0,
    retried = false;
  let interrupt = "objects";
  const ok = (result: unknown, info = {}) => Response.json({ success: true, result, result_info: info });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.headers.get("authorization") !== "Bearer " + config.token)
        return new Response(null, { status: 403 });
      const url = new URL(req.url);
      const path = url.pathname.replace(/^\/accounts\/fixture\//, "");
      if (!throttle) {
        throttle = Date.now();
        return new Response(null, { status: 429, headers: { "retry-after": "1" } });
      }
      if (!retried) {
        if (Date.now() - throttle < 980) return new Response(null, { status: 400 });
        retried = true;
      }
      const match = path.match(/^d1\/database\/(books|sessions)\/query$/);
      if (match && req.method === "POST") {
        const target = match[1] === "books" ? db : sessions;
        const { sql, params } = (await req.json()) as { sql: string; params: string[] };
        if (!sql.trimStart().startsWith("SELECT")) {
          if (interrupt === "sql" && sql.startsWith("INSERT INTO chapters"))
            return new Response(null, { status: 400 });
          writes++;
        }
        const results = await target.batch(
          sql
            .split(";")
            .map((v) => v.trim())
            .filter(Boolean)
            .map((v) => (params.length ? target.prepare(v).bind(...params) : target.prepare(v))),
        );
        return ok(results);
      }
      const prefix = "r2/buckets/objects/objects";
      if (path === prefix) {
        const start = Number(url.searchParams.get("cursor") ?? 0);
        const page = [...objects.keys()].slice(start, start + 3).map((key) => ({ key }));
        const next = start + page.length;
        return ok(
          page,
          next < objects.size ? { cursor: String(next), is_truncated: true } : { is_truncated: false },
        );
      }
      if (!path.startsWith(prefix + "/")) return new Response(null, { status: 400 });
      const key = path.slice(prefix.length + 1);
      if (req.method === "GET")
        return objects.has(key) ? new Response(objects.get(key)!) : new Response(null, { status: 404 });
      if (req.method !== "PUT" || objects.has(key)) return new Response(null, { status: 409 });
      active++;
      peak = Math.max(peak, active);
      try {
        const bytes = await req.bytes();
        await Bun.sleep(5);
        if (interrupt === "objects" && objects.size >= 4) return new Response(null, { status: 400 });
        writes++;
        objects.set(key, bytes);
        return ok({ key });
      } finally {
        active--;
      }
    },
  });
  try {
    const cloud = new Cloud(config, server.url.origin);
    const dry = await transfer(directory, { auth });
    assert.ok(dry.objects > 4 && dry.bytes > 0 && dry.rows > 0 && dry.d1WriteBatches > 0);
    assert.equal(writes, 0);
    const run = () => transfer(directory, { auth, cloud });
    await assert.rejects(run(), /interrupted/);
    assert.equal(active, 0);
    assert.ok(peak > 1 && peak <= 4 && retried);
    assert.equal(objects.size, 4);
    const partial = writes;
    await assert.rejects(transfer(directory, { cloud }), /different snapshot/);
    assert.equal(writes, partial);
    interrupt = "sql";
    await assert.rejects(run(), /refused/);
    assert.equal(objects.size, dry.r2Puts);
    assert.ok(!objects.has(omitted));
    assert.equal(await db.prepare("SELECT root_hash FROM server_state").first("root_hash"), null);
    interrupt = "";
    const complete = await run();
    assert.ok("skipped" in complete && complete.skipped === dry.objects);
    assert.equal(await sessions.prepare("SELECT count(*) AS n FROM sessions").first("n"), 1);
    const final = writes;
    await run();
    assert.equal(writes, final);
    const key = [...objects.keys()].find((k) => k.length === 64)!;
    const original = objects.get(key)!;
    objects.set(key, new Uint8Array(original.length));
    await assert.rejects(run(), /interrupted/);
    objects.set(key, original);
    await db.prepare("UPDATE books SET label='changed'").run();
    await assert.rejects(run(), /different snapshot/);
    assert.equal(writes, final);
    console.log("HTTP import, backoff, interruption, resume, digests and snapshot refusal passed");
  } finally {
    server.stop(true);
    await mf.dispose();
  }
}

import assert from "node:assert/strict";
import { local } from "../local.ts";
import { schema } from "../import.ts";
import { random, hash } from "../src/cardea.ts";
import { day, now } from "../src/store.ts";

const prefix = random(12),
  HAWK = prefix + random(20),
  session = prefix + random(20);
const headers = (token: string) => ({ "content-type": "application/json", authorization: "Bearer " + token });
const post = (data: unknown, token = HAWK) => ({
  headers: headers(token),
  method: "POST",
  body: JSON.stringify(data),
});
async function ingress() {
  const apm = random();
  const mf = local({ HAWK, APM_TOKEN_SHA256: await hash(apm) });
  try {
    // Neither D1 binding has a schema. An accidental lookup fails the request.
    const base = (await mf.ready).origin;
    for (const [path, init, status] of [
      ["/auth/app/session", post({ code: "bad", verifier: random() }), 400],
      ["/auth/app/session", post({ code: random(), verifier: "bad" }), 400],
      ["/auth/app/session", post({ code: random(), verifier: ".".repeat(43) }), 400],
      ["/api/books", { headers: headers(random()) }, 401],
      ["/auth/session", { headers: { cookie: "__Host-liveview_session=" + random() } }, 200],
      ["/ws", { headers: { "sec-websocket-protocol": "lv-session." + random() } }, 401],
      ["/api/ingest", post([], apm), 200],
      ["/api/ingest", post([]), 200],
      ["/api/ingest", post([], session), 401],
      ["/api/ingest", { method: "POST", body: "[]" }, 401],
    ] as const) {
      const r = await fetch(base + path, init);
      assert.equal(r.status, status, path);
      assert.deepEqual(Object.values(JSON.parse(r.headers.get("x-measured")!)), [0, 0, 0, 0, 0]);
      await r.arrayBuffer();
    }
  } finally {
    await mf.dispose();
  }
}
async function controls(manual: boolean) {
  const old = random(12);
  const mf = local({ HAWK, PREVIOUS_EDGE_KEY: old, ALLOWED_SUBJECTS: ["reader"] });
  try {
    const base = (await mf.ready).origin;
    const db = await mf.getD1Database("DB"),
      auth = await mf.getD1Database("AUTH");
    await schema(db);
    await schema(auth, true);
    const peer = old + random(20);
    for (const [token, id] of [
      [session, "main"],
      [peer, "peer"],
    ] as const)
      await auth
        .prepare("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?)")
        .bind(id, await hash(token), "reader", "app", id, id, now(), now(), now() + 3600, now() + 3600, null)
        .run();
    if (manual) await db.prepare("UPDATE server_state SET mode='saver'").run();
    else await db.prepare("INSERT INTO usage_day VALUES(?,50000,0,0,0,0)").bind(day()).run();
    const signed = async (token: string) =>
      (
        (await (await fetch(base + "/auth/session", { headers: headers(token) })).json()) as {
          signed_in: boolean;
        }
      ).signed_in;
    assert.equal((await fetch(base + "/api/books", { headers: headers(session) })).status, 503);
    assert.ok(await signed(session));
    assert.ok(await signed(peer));
    assert.equal((await fetch(base + "/internal/usage", { headers: headers(HAWK) })).status, 200);
    assert.equal((await fetch(base + "/internal/revoke", post({ id: "peer" }))).status, 204);
    assert.ok(!(await signed(peer)));
    assert.equal((await fetch(base + "/auth/logout", post({}, session))).status, 200);
    assert.ok(!(await signed(session)));
    assert.equal(
      (
        await fetch(base + "/internal/usage", {
          ...post(manual ? { mode: "normal" } : { lift: true }),
          method: "PUT",
        })
      ).status,
      200,
    );
    assert.equal((await fetch(base + "/api/books", { headers: headers(HAWK) })).status, 200);
  } finally {
    await mf.dispose();
  }
}
async function burst() {
  const mf = local({ HAWK });
  try {
    const base = (await mf.ready).origin;
    const d = await mf.getD1Database("DB");
    await schema(d);
    await d.prepare("INSERT INTO usage_day VALUES(?,49750,0,0,0,0)").bind(day()).run();
    const codes = await Promise.all(
      Array.from({ length: 300 }, async () => {
        const res = await fetch(base + "/api/progress", { headers: headers(HAWK) });
        await res.arrayBuffer();
        return res.status;
      }),
    );
    assert.equal(codes.filter((x) => x === 200).length, 250);
    assert.equal(codes.filter((x) => x === 503).length, 50);
    assert.equal(await d.prepare("SELECT requests FROM usage_day").first("requests"), 50000);
    console.log("300 concurrent requests, 250 remaining slots, exactly 250 admitted");
  } finally {
    await mf.dispose();
  }
}
async function largeWrites() {
  const mf = local({ HAWK });
  try {
    const base = (await mf.ready).origin;
    const d = await mf.getD1Database("DB");
    await schema(d);
    await d.batch([
      d.prepare("INSERT INTO books(slug,label,default_rendition) VALUES('b','B','text')"),
      d.prepare("INSERT INTO renditions VALUES('b','text','Read','en',NULL,1,1)"),
      d.prepare(
        "INSERT INTO editions(book_slug,rendition,lang,label,ord) VALUES('b','text','en','English',1)",
      ),
      d.prepare(
        "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<2000) INSERT INTO chapters(book_slug,rendition,lang,rel_path,file_type,content_hash,speech_hash) SELECT 'b','text','en',CAST(x AS TEXT),'markdown','c','s' FROM n",
      ),
    ]);
    let accepted = 0,
      total = 0;
    const batches = [0, 1].map((v) =>
      post({
        op: "enqueue",
        revision: 0,
        jobs: Array.from({ length: 2000 }, (_, i) => [
          "b",
          "text",
          "en",
          String(i + 1),
          "",
          String(v),
          "s",
          0,
          1,
        ]),
      }),
    );
    for (let i = 0; i < 120; i++) {
      const r = await fetch(base + "/internal/speech", batches[i % 2]);
      if (total >= 10000) {
        assert.equal(r.status, 503);
        assert.equal(r.headers.get("x-liveview-mode"), "saver");
        continue;
      }
      assert.equal(r.status, 204);
      const writes = JSON.parse(r.headers.get("x-measured")!).rows_written;
      assert.ok(writes >= 2000);
      total += writes;
      accepted++;
      assert.equal(await d.prepare("SELECT rows_written FROM usage_day").first("rows_written"), total);
    }
    assert.ok(total >= 10000 && accepted < 6);
    console.log("120 heavy writes", accepted, "admitted", total, "D1 rows written");
  } finally {
    await mf.dispose();
  }
}
export async function protection() {
  await meters();
  await ingress();
  await controls(true);
  await controls(false);
  await burst();
  await largeWrites();
}

export async function meters() {
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const built = await Bun.build({ entrypoints: ["test/meter.ts"], target: "browser" });
  if (!built.success) throw new AggregateError(built.logs);
  const script = await built.outputs[0]!.text();
  const names = ["first", "second", "third"];
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      cf: false,
      logRequests: false,
      telemetry: { enabled: false },
      workers: [...names, "cost"].map((name) => ({
        name,
        script,
        modules: true,
        compatibilityDate: "2026-12-01",
        d1Databases: { DB: name === "cost" ? "cost" : "shared" },
      })),
    }),
  );
  try {
    const send = async (name: string, n: number, cost: Record<string, number> = {}) =>
      (
        await (
          await mf.getWorker(name)
        ).fetch("https://meter.invalid", { method: "POST", body: JSON.stringify({ n, cost }) })
      ).status;
    const db = await mf.getD1Database("DB", "first");
    await schema(db);
    await db.prepare("INSERT INTO usage_day VALUES(?,49800,0,0,0,0)").bind(day()).run();
    for (const n of names) assert.equal(await send(n, 199), 204);
    for (const n of names) assert.equal(await send(n, 1), 204);
    for (const n of names) assert.equal(await send(n, 1), 503);
    assert.equal(await db.prepare("SELECT requests FROM usage_day").first("requests"), 50400);
    const other = await mf.getD1Database("DB", "cost");
    await schema(other);
    for (const [field, threshold] of Object.entries({
      rows_written: 500,
      rows_read: 1000000,
      r2_reads: 2000,
      r2_writes: 100,
    })) {
      const current = async () =>
        Number(await other.prepare("SELECT " + field + " FROM usage_day").first(field));
      assert.equal(await send("cost", 1, { [field]: threshold - 1 }), 204);
      assert.equal(await current(), 0);
      assert.equal(await send("cost", 1, { [field]: 1 }), 204);
      assert.equal(await current(), threshold);
    }
    console.log("All operation thresholds flushed. Three isolates sharing D1 reached 50,400 requests");
  } finally {
    await mf.dispose();
  }
}

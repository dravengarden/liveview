import assert from "node:assert/strict";
import { local } from "../local.ts";
import { schema } from "../import.ts";
import { random } from "../src/cardea.ts";
import { day, digest } from "../src/store.ts";

export async function publication() {
  const HAWK = random(32);
  const mf = local({ HAWK });
  try {
    const db = await mf.getD1Database("DB");
    await schema(db);
    const script = digest("text"),
      audio = digest("audio"),
      marks = digest("[]");
    await db.batch([
      db.prepare("UPDATE server_state SET root_hash=?").bind(digest("fixture")),
      db.prepare("INSERT INTO books(slug,label,default_rendition,audio_on) VALUES('book','Test','text',0)"),
      db.prepare("INSERT INTO renditions VALUES('book','text','Read','en',NULL,1,1)"),
      db.prepare(
        "INSERT INTO editions(book_slug,rendition,lang,label,ord) VALUES('book','text','en','English',1)",
      ),
      ...["a.md", "b.md", "c.md"].map((p) =>
        db
          .prepare(
            "INSERT INTO chapters(book_slug,rendition,lang,rel_path,file_type,content_hash,speech_hash) VALUES('book','text','en',?1,'markdown',?2,?2)",
          )
          .bind(p, script),
      ),
      db
        .prepare(
          "INSERT INTO assets(content_hash,mime,size) VALUES(?1,'audio/x-caf',5),(?2,'application/json',2)",
        )
        .bind(audio, marks),
    ]);
    const base = (await mf.ready).origin;
    const headers = { authorization: "Bearer " + HAWK, "content-type": "application/json" };
    const send = (path: string, method = "GET", data?: unknown) =>
      fetch(base + path, { headers, method, ...(data ? { body: JSON.stringify(data) } : {}) });
    const speech = (op: string, fields = {}) => send("/internal/speech", "POST", { op, ...fields });
    const dag = async () => {
      const response = await send("/api/dag");
      assert.equal(response.status, 200);
      const { root, resources } = (await response.json()) as { root: string; resources: { kind: string }[] };
      assert.equal((await send("/api/root")).headers.get("etag"), JSON.stringify(root));
      return { root, recordings: resources.filter((r) => r.kind === "audio").length };
    };
    assert.equal((await send("/api/audio/book", "PUT", { on: true })).status, 204);
    assert.equal(
      ((await (await speech("claim", { automatic: false })).json()) as { job: unknown }).job,
      null,
    );
    const start = await dag();
    assert.equal(start.recordings, 0);
    for (let i = 0; i < 3; i++) {
      if (i === 1) await db.prepare("UPDATE speech_jobs SET priority=100 WHERE rel_path='b.md'").run();
      const { job, revision } = (await (await speech("claim")).json()) as {
        job: { automatic: number; rel_path: string; recipe: string; lease_token: string };
        revision: number;
      };
      assert.equal(job.automatic, 1);
      if (i === 1) {
        // A reader can promote a recording even after Hawk has claimed it.
        assert.equal(
          (await send("/api/audio?path=book/" + job.rel_path + "&lang=en&rendition=text")).status,
          503,
        );
        assert.equal(
          await db.prepare("SELECT automatic FROM speech_jobs WHERE status='running'").first("automatic"),
          0,
        );
      }
      const done = await speech("finish", {
        key: ["book", "text", "en", job.rel_path, ""],
        voice: job.recipe,
        token: job.lease_token,
        audio,
        marks,
        revision,
      });
      assert.equal(done.status, 204);
      const visible = await dag();
      if (i === 0) assert.deepEqual(visible, start);
      else assert.equal(visible.recordings, i + 1);
    }
    const bucket = await mf.getR2Bucket("OBJECTS");
    await bucket.put(audio, "audio");
    await db.batch([
      db.prepare("UPDATE chapters SET audio_hash=NULL,marks_hash=NULL"),
      db.prepare("UPDATE server_state SET content_epoch=content_epoch+1"),
    ]);
    assert.equal((await dag()).recordings, 3);
    const lease = (await (await send("/internal/publish", "POST", { op: "lease" })).json()) as {
      token: string;
    };
    assert.equal((await send("/internal/publish", "POST", { op: "gc", token: lease.token })).status, 200);
    assert.equal(await bucket.head(audio), null);
    assert.equal((await dag()).recordings, 0);
    // Two workers race for the last automatic slot. Explicit requests still run.
    await db.prepare("UPDATE books SET audio_on=0,audio_set_at=0").run();
    assert.equal((await send("/api/audio/book", "PUT", { on: true })).status, 204);
    await db.prepare("UPDATE usage_day SET requests=299 WHERE day=?1").bind(-day()).run();
    const claim = async (automatic = true) =>
      (
        (await (await speech("claim", { automatic })).json()) as {
          job: { automatic: number; rel_path: string } | null;
        }
      ).job;
    const winners = (await Promise.all([claim(), claim()])).filter(Boolean);
    assert.equal(winners.length, 1);
    assert.equal(await claim(), null);
    const next = await db
      .prepare("SELECT rel_path FROM speech_jobs WHERE status='queued' LIMIT 1")
      .first("rel_path");
    assert.equal((await send("/api/audio?path=book/" + next + "&lang=en&rendition=text")).status, 503);
    assert.equal((await claim(false))?.automatic, 0);
    assert.equal(
      await db.prepare("SELECT requests FROM usage_day WHERE day=?1").bind(-day()).first("requests"),
      300,
    );
    console.log("Automatic batch, in-flight promotion and immediate queue drain publication passed");
  } finally {
    await mf.dispose();
  }
}

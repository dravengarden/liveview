import assert from "node:assert/strict";
import { local } from "../local.ts";
import { schema } from "../import.ts";
import { random } from "../src/cardea.ts";
import { digest } from "../src/store.ts";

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
    console.log("Automatic batch, in-flight promotion and immediate queue drain publication passed");
  } finally {
    await mf.dispose();
  }
}

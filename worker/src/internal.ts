import { gunzipSync } from "fflate";
import {
  day,
  digest,
  empty,
  fail,
  now,
  object,
  str,
  type Store,
  type Statement,
  type Row,
  type Value,
} from "./store.ts";
import { random } from "./cardea.ts";
import { bytes, text } from "./content.ts";
import { resolveJob, reportVoices } from "./speech.ts";
import { forget } from "./auth.ts";

export const keys: Record<string, string> = {
  server_state: "id",
  books: "slug",
  renditions: "book_slug,kind",
  editions: "book_slug,rendition,lang",
  chapters: "book_slug,rendition,lang,rel_path",
  assets: "content_hash",
  speech_policy: "book_slug,rendition",
  speech_jobs: "book_slug,rendition,lang,rel_path,profile",
  progress: "path",
  settings: "key",
  usage_day: "day",
  library_state: "id",
  library_history: "revision",
};
const reads = new Set([
  "published_subtrees",
  "publish_book_keys",
  "publish_rendition_keys",
  "publish_edition_keys",
  "chapter_states",
  "document_states",
  "state",
  "audio_missing",
  "audio_made",
  "policies",
  "rendition_voices",
  "speech_variants",
  "asset_live",
  "book_packs",
  "default_langs",
  "policy",
]);
const publish = new Set([
  "publish_fence_more",
  "publish_drop_books",
  "publish_drop_renditions",
  "publish_drop_editions",
  "publish_drop_chapters",
  "publish_books",
  "publish_renditions",
  "publish_editions",
  "publish_chapters",
  "publish_documents",
  "publish_scripts",
  "publish_drop_stale_jobs",
  "publish_policies",
  "publish_drop_policies",
  "publish_drop_variants",
  "publish_clear_audio",
  "publish_remake_audio",
  "job_enqueue",
]);
function values(args: unknown): Value[] {
  if (!Array.isArray(args) || args.some((v) => v !== null && typeof v !== "number" && typeof v !== "string"))
    return fail(400);
  return args;
}
function statement(item: unknown): Statement {
  const [name, ...args] = values(item);
  return [str(name), ...args];
}
// Precompute durations before a row can refer to its marks. Concurrent uploads
// retry a conditional R2 write. Reading a whole list then costs one index read.
async function indexMarks(s: Store, key: string, data: Uint8Array) {
  const marks: unknown = JSON.parse(text(data));
  if (!Array.isArray(marks)) return;
  const end = marks.at(-1)?.end_ms;
  if (typeof end !== "number" || end <= 0) return;
  for (let i = 0; i < 4; i++) {
    const previous = await s.get("derived/marks");
    const durations = previous ? await previous.json<Record<string, number>>() : {};
    if (durations[key] === end / 1000) return;
    durations[key] = end / 1000;
    s.counts.r2_writes++;
    if (
      await s.env.OBJECTS.put("derived/marks", JSON.stringify(durations), {
        onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: "*" },
      })
    )
      return;
  }
  fail(503);
}
async function objects(s: Store, req: Request, key: string) {
  if (!/^[0-9a-f]{64}$/.test(key)) return fail(400);
  if (req.method === "GET") {
    const file = await s.get(key);
    return file
      ? new Response(file.body, {
          headers: { "content-type": file.httpMetadata?.contentType ?? "application/octet-stream" },
        })
      : empty(404);
  }
  const mime = req.headers.get("content-type") ?? "application/octet-stream";
  const data = new Uint8Array(await req.arrayBuffer());
  if (digest(mime.startsWith("application/vnd.liveview.body+gzip") ? gunzipSync(data) : data) !== key)
    return fail(422);
  if (mime === "application/json") await indexMarks(s, key, data);
  await s.put(key, data, mime);
  await s.query("asset_register", JSON.stringify([[key, mime, data.length]]), Date.now());
  return (await s.query("asset_live", key)).length ? empty() : empty(409);
}
async function publishBatch(s: Store, v: Record<string, unknown>) {
  const t = Date.now();
  if (v.op === "lease") {
    const token = random();
    const result = await s.batch([["publish_lease", token, t + 120000, t]]);
    return result[0]!.meta.changes ? Response.json({ token }) : empty(409);
  }
  const token = str(v.token);
  if (v.op === "renew" || v.op === "release") {
    const result = await s.batch([
      v.op === "renew" ? ["publish_renew", token, t + 120000] : ["publish_release", token],
    ]);
    return empty(result[0]!.meta.changes ? 204 : 409);
  }
  if (v.op === "gc") {
    if (!(await s.batch([["publish_renew", token, t + 120000]]))[0]!.meta.changes) return empty(409);
    const pending = (
      await s.batch<{ content_hash: string }>([["gc_condemn", t, t - 1800000, token], ["gc_pending"]])
    )[1]!.results
      .slice(0, 1000)
      .map((x) => x.content_hash);
    if (pending.length) {
      if (!(await s.hub("invalidate", { method: "POST", body: "{}" })).ok) fail(503);
      s.counts.r2_writes += pending.length;
      await s.env.OBJECTS.delete(pending);
      await s.query("gc_finish", JSON.stringify(pending));
    }
    return Response.json({ deleted: pending.length });
  }
  if (v.op !== "commit" || !Array.isArray(v.steps) || !Array.isArray(v.hashes)) return fail(400);
  const steps = v.steps.map(statement);
  if (steps.some(([name, ...args]) => !publish.has(name) || (name === "job_enqueue" && args[3] !== 1)))
    return fail(400);
  // No supplemental fence may clear batch_ok after any row has changed.
  const more = steps.filter(([name]) => name === "publish_fence_more");
  const mutations = steps.filter(([name]) => name !== "publish_fence_more");
  if (v.text != null || v.audio != null)
    more.push(["publish_fence_more", JSON.stringify([v.text, v.audio].filter(Boolean))]);
  const fence: Statement = [
    "publish_fence",
    v.expected == null ? null : str(v.expected),
    token,
    Number(v.revision),
    JSON.stringify(v.hashes),
  ];
  const move: Statement = [
    "publish_move",
    str(v.root),
    t,
    v.text == null ? null : str(v.text),
    v.audio == null ? null : str(v.audio),
    v.policies_changed ? 1 : 0,
  ];
  const result = await s.batch([fence, ...more, ...mutations, move]);
  if (!result.at(-1)!.meta.changes) return empty(409);
  await s.push({
    type: "TreeUpdate",
    tree: v.text ? JSON.parse(text(gunzipSync(await bytes(s, str(v.text))))) : [],
  });
  await s.push({ type: "SpeechQueued" });
  return empty();
}
// Inspect the latest promotion before the job disappears, and the remaining
// queue after the write, in the same D1 transaction as the recording.
const pending: Statement = [
  "SELECT 1 FROM speech_jobs INDEXED BY speech_jobs_claim WHERE status IN ('queued','running') LIMIT 1",
];
function requested(key: Value[]): Statement {
  return [
    "SELECT automatic FROM speech_jobs WHERE book_slug=?1 AND rendition=?2 AND lang=?3 AND rel_path=?4 AND profile=?5",
    ...key.slice(0, 4),
    key[4] ?? "",
  ];
}
async function publishRecording(s: Store, result: D1Result<Row>[]) {
  const job = result[0]!.results[0];
  if (job && (job.automatic === 0 || !result.at(-1)!.results.length))
    await s.hub("invalidate", { method: "POST", body: "{}" });
}
async function jobs(s: Store, v: Record<string, unknown>) {
  const t = Date.now();
  if (v.op === "voices") return reportVoices(s, v);
  if (v.op === "online") return Response.json(await (await s.hub("online")).json());
  if (v.op === "enqueue") {
    if (!Array.isArray(v.jobs)) return fail(400);
    await s.query("job_enqueue", JSON.stringify(v.jobs), t, Number(v.revision), 0);
    await s.push({ type: "SpeechQueued" });
    return empty();
  }
  if (v.op === "claim") {
    // Negative day IDs reserve the automatic-job tally without changing the shared schema.
    const token = random(),
      date = -day();
    const claim = QUERIES.job_claim!.replace(
      "WHERE j.status IN",
      "WHERE j.attempts<3 AND (j.automatic=0 OR (?5=1 AND coalesce((SELECT requests FROM usage_day WHERE day=?4),0)<300)) AND j.status IN",
    );
    const result = await s.batch([
      [
        "UPDATE speech_jobs SET status='failed',lease_token=NULL,lease_until=NULL,finished_at=?1 WHERE status='running' AND attempts>=3 AND lease_until<?1",
        t,
      ],
      [claim, token, t, v.interactive ? 1 : 0, date, v.automatic === false ? 0 : 1],
      [
        `INSERT INTO usage_day SELECT ?1,1,0,0,0,0 WHERE EXISTS(SELECT 1 FROM speech_jobs WHERE status='running' AND lease_token=?2 AND automatic=1) ON CONFLICT(day) DO UPDATE SET requests=requests+1`,
        date,
        token,
      ],
      ["state"],
      pending,
    ]);
    if (result[0]!.meta.changes && !result[4]!.results.length)
      await s.hub("invalidate", { method: "POST", body: "{}" });
    const job = result[1]!.results[0];
    if (job && job.profile === "") {
      const policy = await resolveJob(
        s,
        str(job.book_slug),
        str(job.rendition),
        str(job.lang),
        str(job.rel_path),
      );
      return Response.json({ job: { ...job, recipe: policy.recipe }, revision: policy.revision });
    }
    return Response.json({ job: job ?? null, revision: result[3]!.results[0]!.policy_revision });
  }
  if (v.op === "missing") {
    // Hawk must also see unscripted chapters to restore archived recordings.
    const missing = QUERIES.audio_missing!.replace(
      "c.rel_path, c.speech_hash",
      "c.rel_path, c.content_hash, c.body_hash, c.speech_hash",
    )
      .replace("AND c.speech_hash IS NOT NULL", "")
      .replace(
        "OR c.audio_speech_hash IS NOT c.speech_hash",
        "OR (c.speech_hash IS NOT NULL AND c.audio_speech_hash IS NOT c.speech_hash)",
      );
    return Response.json(await s.query(missing, v.book == null ? null : str(v.book)));
  }
  const key = values(v.key);
  if (v.op === "archive") {
    if (key.length !== 4) return fail(400);
    const audio = str(v.audio),
      content = str(v.content);
    const guard =
      "book_slug=?1 AND rendition=?2 AND lang=?3 AND rel_path=?4 AND content_hash=?5 AND audio_hash IS NULL AND (SELECT audio_on FROM books WHERE slug=?1)=1 AND (SELECT batch_ok FROM server_state WHERE id=1)=1";
    const result = await s.batch([
      requested(key),
      ["objects_fence", JSON.stringify([audio])],
      [
        "UPDATE server_state SET content_epoch=content_epoch+1 WHERE id=1 AND EXISTS(SELECT 1 FROM chapters WHERE " +
          guard +
          ")",
        ...key,
        content,
      ],
      [
        "DELETE FROM speech_jobs WHERE book_slug=?1 AND rendition=?2 AND lang=?3 AND rel_path=?4 AND profile='' AND EXISTS(SELECT 1 FROM chapters WHERE " +
          guard +
          ")",
        ...key,
        content,
      ],
      [
        "UPDATE chapters SET audio_hash=?6,marks_hash=NULL,audio_voice=?7,audio_speech_hash=NULL WHERE " +
          guard,
        ...key,
        content,
        audio,
        str(v.voice),
      ],
      ["objects_fence_end"],
      pending,
    ]);
    if (!result[4]!.meta.changes) return empty(409);
    await publishRecording(s, result);
    await s.push({ type: "chapter-ready", book: key[0], rendition: key[1], lang: key[2], path: key[3] });
    return empty();
  }
  if (v.op === "script") {
    if (key.length !== 4) return fail(400);
    const result = await s.batch([
      [
        `UPDATE chapters SET speech_hash=?6 WHERE book_slug=?1 AND rendition=?2 AND lang=?3 AND rel_path=?4 AND body_hash=?5 AND (SELECT audio_on FROM books WHERE slug=?1)=1`,
        ...key,
        str(v.body),
        str(v.script),
      ],
      [
        `DELETE FROM speech_jobs WHERE book_slug=?1 AND rendition=?2 AND lang=?3 AND rel_path=?4 AND speech_hash<>?5 AND EXISTS (SELECT 1 FROM chapters WHERE book_slug=?1 AND rendition=?2 AND lang=?3 AND rel_path=?4 AND speech_hash=?5 AND body_hash=?6 AND (SELECT audio_on FROM books WHERE slug=?1)=1)`,
        ...key,
        str(v.script),
        str(v.body),
      ],
    ]);
    return empty(result[0]!.meta.changes ? 204 : 409);
  }
  if (v.op === "attach") {
    if (key.length !== 4) return fail(400);
    const a = str(v.audio),
      m = v.marks == null ? null : str(v.marks);
    const args = [...key, str(v.script), str(v.voice), Number(v.revision)];
    const result = await s.batch([
      requested(key),
      ["objects_fence", JSON.stringify(m ? [a, m] : [a])],
      ["audio_bake_epoch", ...args],
      ["audio_bake", ...args, a, m],
      ["audio_bake_job", ...args],
      ["objects_fence_end"],
      pending,
    ]);
    if (!result[3]!.meta.changes) return empty(409);
    if (result[4]!.meta.changes) await publishRecording(s, result);
  } else {
    if (key.length !== 5) return fail(400);
    const lease = [...key, str(v.token)];
    if (v.op !== "finish") {
      const step: Statement =
        v.op === "renew"
          ? ["job_renew", ...lease, t]
          : v.op === "release"
            ? ["job_release", ...lease]
            : v.op === "fail"
              ? ["job_fail", ...lease, "speech failed", 3, t]
              : fail(400);
      const outcome = await s.batch(v.op === "fail" ? [step, pending] : [step]);
      if (!outcome[0]!.meta.changes) return empty(409);
      if (v.op === "fail" && !outcome[1]!.results.length)
        await s.hub("invalidate", { method: "POST", body: "{}" });
      return empty();
    }
    let revision = Number(v.revision);
    if (!key[4]) {
      const wanted = await resolveJob(s, str(key[0]), str(key[1]), str(key[2]), str(key[3]));
      if (wanted.recipe !== v.voice) {
        await s.query("job_release", ...lease);
        return empty(409);
      }
      revision = wanted.revision;
    }
    const args = [...lease, revision],
      a = str(v.audio),
      m = str(v.marks);
    const steps: Statement[] = [requested(key), ["objects_fence", JSON.stringify([a, m])]];
    if (!key[4]) steps.push(["job_finish_chapter", ...args, a, m, str(v.voice)]);
    steps.push(
      ["job_finish_epoch", ...args],
      key[4] ? ["job_finish_variant", ...args, a, m, t] : ["job_finish_default", ...args],
      ["objects_fence_end"],
      pending,
    );
    const result = await s.batch(steps);
    if (!result.at(-3)!.meta.changes) return empty(409);
    await publishRecording(s, result);
  }
  await s.push({ type: "chapter-ready", book: key[0], rendition: key[1], lang: key[2], path: key[3] });
  return empty();
}
export async function internal(s: Store, req: Request, url: URL, param: string) {
  if (url.pathname.startsWith("/internal/objects/")) return objects(s, req, param);
  if (url.pathname.startsWith("/internal/backup/")) {
    if (!Object.hasOwn(keys, param)) return empty(404);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return empty(400);
    return Response.json(
      await s.query("SELECT * FROM " + param + " ORDER BY " + keys[param] + " LIMIT 250 OFFSET ?1", offset),
    );
  }
  if (url.pathname === "/internal/usage") {
    if (req.method === "PUT") {
      const v = await object(req);
      if (v.lift === true) await s.query("UPDATE server_state SET lifted_day=?1 WHERE id=1", day());
      else if (v.mode === "normal" || v.mode === "saver")
        await s.query("UPDATE server_state SET mode=?1 WHERE id=1", v.mode);
      else return empty(400);
    }
    return Response.json(
      (
        await s.query(
          "SELECT mode,lifted_day,usage_day.* FROM server_state LEFT JOIN usage_day ON day=?1 WHERE id=1",
          day(),
        )
      )[0],
    );
  }
  const v = await object(req, 32000000);
  if (url.pathname === "/internal/revoke") {
    const id = str(v.id);
    if (!id) return empty(400);
    await s.auth("revoke", id, now());
    forget();
    await s.hub("close", { method: "POST", body: id });
    return empty();
  }
  if (v.op === "read") {
    const [name, ...args] = statement(v.statement);
    if (!reads.has(name)) return empty(400);
    return Response.json(await s.query(name, ...args));
  }
  return url.pathname === "/internal/publish" ? publishBatch(s, v) : jobs(s, v);
}

import type { Miniflare } from "miniflare";
import { chaptersSql, metadataSql } from "../src/projection.ts";
export async function plans(db: Awaited<ReturnType<Miniflare["getD1Database"]>>) {
  const shared = Object.fromEntries(
    (await Bun.file("../src/store/sql/queries.sql").text())
      .split(/^-- name: /m)
      .slice(1)
      .map((section) => [
        section.split(/\s/)[0]!,
        section.slice(section.indexOf("\n")).split(";")[0]!.trim(),
      ]),
  );
  const statements: Record<string, string> = {
    state: shared.state!,
    has_documents: shared.has_documents!,
    dag_chapters: shared.dag_chapters!,
    speech_assets: shared.speech_assets!,
    document_resources: shared.document_resources!,
    sources: shared
      .speech_sources!.replace("c.rendition,", "c.book_slug, c.rendition,")
      .replace("c.book_slug = ?1 AND ", ""),
    policies: shared.policies!,
    voices: shared.rendition_voices!,
    audio: "SELECT slug,audio_on FROM books",
    trees: "SELECT tree_text_hash,tree_audio_hash FROM server_state WHERE id=1",
    books: shared.books!,
    renditions: "SELECT * FROM renditions ORDER BY book_slug,ord",
    editions: "SELECT book_slug,rendition,lang,label FROM editions ORDER BY book_slug,rendition,ord",
    artwork: shared.dag_artwork!,
    projection: chaptersSql,
    metadata: metadataSql,
  };
  for (const [name, sql] of Object.entries(statements)) {
    const run = (prefix: string) => {
      const q = db.prepare(prefix + sql);
      return (
        sql.includes("?1") ? q.bind(name === "metadata" ? JSON.stringify(["a".repeat(64)]) : null) : q
      ).all<{ detail: string }>();
    };
    const result = await run("");
    const plan = await run("EXPLAIN QUERY PLAN ");
    console.log(name, result.meta.rows_read, plan.results.map((r) => r.detail).join(" / "));
  }
}

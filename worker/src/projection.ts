// One ordered pass supplies speech lists, legacy chapters and version 2 resource maps.
export const chaptersSql = `SELECT c.book_slug,c.rendition,c.lang,c.rel_path,c.content_hash,c.render_version,
 c.file_type,c.html_bytes,c.audio_hash,c.marks_hash,c.asset_hash,c.audio_voice,
 c.speech_hash IS NULL AS silent,j.status AS job_status,
 CASE WHEN c.body_version=2 THEN c.resources END AS resources
 FROM chapters c LEFT JOIN speech_jobs j ON j.book_slug=c.book_slug AND j.rendition=c.rendition
 AND j.lang=c.lang AND j.rel_path=c.rel_path AND j.profile=''
 ORDER BY c.book_slug,c.rendition,c.lang,c.rel_path`;
export const metadataSql = `SELECT a.content_hash,a.size,a.mime,a.condemned_at FROM json_each(?1) k
 CROSS JOIN assets a ON a.content_hash=k.value`;

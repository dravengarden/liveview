-- Run against the database snapshot, before copying objects and scripts.
-- Include all registered objects, even those still in their collection grace
-- period. A live reference without a registration must also appear, as missing.
WITH refs(hash) AS (
    SELECT r.value FROM chapters c, json_each(c.resources) r
    UNION SELECT h.value FROM chapters c, json_each(json_array(
        c.body_hash, c.asset_hash, c.audio_hash, c.marks_hash)) h
    UNION SELECT h.value FROM books b, json_each(json_array(
        b.cover_hash, b.backdrop_hash, b.card_backdrop_hash, b.pack_hash)) h
    UNION SELECT h.value FROM speech_jobs j, json_each(json_array(j.audio_hash, j.marks_hash)) h
    UNION SELECT h.value FROM server_state s, json_each(json_array(s.tree_text_hash, s.tree_audio_hash)) h
), objects(hash) AS (
    SELECT content_hash FROM assets WHERE condemned_at IS NULL
    UNION SELECT hash FROM refs WHERE hash IS NOT NULL
)
SELECT 'objects' AS folder, o.hash, coalesce(a.mime, 'MISSING') AS mime
FROM objects o LEFT JOIN assets a ON a.content_hash = o.hash AND a.condemned_at IS NULL
UNION
SELECT 'scripts', speech_hash, 'script' FROM chapters WHERE speech_hash IS NOT NULL
UNION
SELECT 'scripts', speech_hash, 'script' FROM speech_jobs
ORDER BY 1, 2;

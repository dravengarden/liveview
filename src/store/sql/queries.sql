-- Every statement of the store, by name. Parameters are numbered. A list is one
-- JSON parameter, read with json_each(), of at most 1.5 MB.
--
-- Statements that belong together are sent as one batch: all or nothing, in
-- order, with no read in between. So a conditional write proves its condition
-- itself, the statement that changes the condition is the last one, and its
-- count of changed rows says whether anything was applied.

-- ── Catalog ──────────────────────────────────────────────────────────────────

-- name: books
SELECT slug, label, description, tags, collection, author, cover_hash, backdrop_hash,
    card_backdrop_hash, default_rendition, created_at, updated_at
FROM books ORDER BY slug;

-- name: renditions  (?1 book)
SELECT kind, label, default_lang, voice, manifest, ord
FROM renditions WHERE book_slug = ?1 ORDER BY ord;

-- name: editions  (?1 book, ?2 rendition)
SELECT lang, label, ord FROM editions
WHERE book_slug = ?1 AND rendition = ?2 ORDER BY ord;

-- name: chapter  (?1 book, ?2 rendition, ?3 lang, ?4 path)
SELECT book_slug, rendition, lang, rel_path, file_type, body_hash, asset_hash, audio_hash,
    marks_hash, content_hash, render_version, audio_voice
FROM chapters WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4;

-- name: tree_hash  (?1 rendition)
SELECT CASE ?1 WHEN 'text' THEN tree_text_hash WHEN 'audio' THEN tree_audio_hash END
FROM server_state WHERE id = 1;

-- name: narration_texts  (?1 [key])
SELECT key, text FROM narration WHERE key IN (SELECT value FROM json_each(?1));

-- name: state
SELECT root_hash, content_epoch, deployed_at, policy_revision, publish_token
FROM server_state WHERE id = 1;

-- name: manifest_chapters  (?1 book)
SELECT c.rendition, c.lang, c.rel_path, c.content_hash, c.file_type, c.audio_hash, c.marks_hash,
    aa.size AS audio_size, aa.mime AS audio_mime, c.asset_hash, ab.size AS asset_size, t.status
FROM chapters c
LEFT JOIN assets aa ON aa.content_hash = c.audio_hash
LEFT JOIN assets ab ON ab.content_hash = c.asset_hash
LEFT JOIN audio_tasks t USING (book_slug, rendition, lang, rel_path)
WHERE c.book_slug = ?1 ORDER BY c.rendition, c.lang, c.rel_path;

-- name: dag_chapters
SELECT c.book_slug, c.rendition, c.lang, c.rel_path, c.content_hash, c.render_version,
    c.file_type, c.html_bytes, c.audio_hash, aa.size AS audio_size,
    c.marks_hash, am.size AS marks_size, c.asset_hash, ab.size AS asset_size
FROM chapters c
LEFT JOIN assets aa ON aa.content_hash = c.audio_hash
LEFT JOIN assets am ON am.content_hash = c.marks_hash
LEFT JOIN assets ab ON ab.content_hash = c.asset_hash
ORDER BY c.book_slug, c.rendition, c.lang, c.rel_path;

-- name: dag_artwork
SELECT b.slug AS book_slug, b.cover_hash, cover.size AS cover_size,
    b.backdrop_hash, backdrop.size AS backdrop_size,
    b.card_backdrop_hash, card.size AS card_backdrop_size
FROM books b
LEFT JOIN assets cover ON cover.content_hash = b.cover_hash
LEFT JOIN assets backdrop ON backdrop.content_hash = b.backdrop_hash
LEFT JOIN assets card ON card.content_hash = b.card_backdrop_hash
ORDER BY b.slug;

-- ── Objects ──────────────────────────────────────────────────────────────────

-- name: asset  (?1 hash)
SELECT content_hash, mime, size FROM assets WHERE content_hash = ?1;

-- name: asset_register  (?1 [[hash, mime, size]], ?2 now)
INSERT INTO assets (content_hash, mime, size, touched_at)
SELECT value ->> 0, value ->> 1, value ->> 2, ?2 FROM json_each(?1) WHERE true
ON CONFLICT (content_hash) DO UPDATE SET
    mime = excluded.mime, size = excluded.size, touched_at = excluded.touched_at
WHERE assets.condemned_at IS NULL
  AND (assets.touched_at < excluded.touched_at - 600000
       OR assets.mime <> excluded.mime OR assets.size <> excluded.size);

-- name: asset_live  (?1 hash)
SELECT content_hash FROM assets WHERE content_hash = ?1 AND condemned_at IS NULL;

-- The first statement of a batch that attaches objects. It changes one row when
-- all of them are registered, and the others of the batch apply only then.
-- name: objects_fence  (?1 [hash])
UPDATE server_state SET batch_ok = 1
WHERE id = 1 AND NOT EXISTS (
    SELECT 1 FROM json_each(?1) h
    LEFT JOIN assets a ON a.content_hash = h.value AND a.condemned_at IS NULL
    WHERE a.content_hash IS NULL);

-- The last statement of that batch.
-- name: objects_fence_end
UPDATE server_state SET batch_ok = 0 WHERE id = 1;

-- name: legacy_audio
SELECT DISTINCT a.content_hash, a.size
FROM assets a JOIN chapters c ON c.audio_hash = a.content_hash
WHERE a.mime = 'audio/mpeg' ORDER BY a.content_hash;

-- name: audio_replace_epoch  (?1 old hash)
UPDATE server_state SET content_epoch = content_epoch + 1
WHERE id = 1 AND batch_ok = 1 AND EXISTS (SELECT 1 FROM chapters WHERE audio_hash = ?1);

-- name: audio_replace  (?1 old hash, ?2 new hash)
UPDATE chapters SET audio_hash = ?2
WHERE audio_hash = ?1 AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- name: gc_condemn  (?1 now, ?2 cutoff, ?3 publish token)
UPDATE assets SET condemned_at = ?1
WHERE condemned_at IS NULL AND touched_at < ?2
  AND (SELECT publish_token FROM server_state WHERE id = 1) = ?3
  AND content_hash NOT IN (
      SELECT body_hash FROM chapters WHERE body_hash IS NOT NULL
      UNION ALL SELECT asset_hash FROM chapters WHERE asset_hash IS NOT NULL
      UNION ALL SELECT audio_hash FROM chapters WHERE audio_hash IS NOT NULL
      UNION ALL SELECT marks_hash FROM chapters WHERE marks_hash IS NOT NULL)
  AND content_hash NOT IN (
      SELECT cover_hash FROM books WHERE cover_hash IS NOT NULL
      UNION ALL SELECT backdrop_hash FROM books WHERE backdrop_hash IS NOT NULL
      UNION ALL SELECT card_backdrop_hash FROM books WHERE card_backdrop_hash IS NOT NULL
      UNION ALL SELECT pack_hash FROM books WHERE pack_hash IS NOT NULL)
  AND content_hash NOT IN (
      SELECT audio_hash FROM speech_jobs WHERE audio_hash IS NOT NULL
      UNION ALL SELECT marks_hash FROM speech_jobs WHERE marks_hash IS NOT NULL)
  AND content_hash NOT IN (
      SELECT audio_hash FROM speech_audio WHERE audio_hash IS NOT NULL
      UNION ALL SELECT marks_hash FROM speech_audio WHERE marks_hash IS NOT NULL)
  AND content_hash NOT IN (SELECT r.value FROM chapters c, json_each(c.resources) r)
  AND content_hash NOT IN (
      SELECT tree_text_hash FROM server_state WHERE tree_text_hash IS NOT NULL
      UNION ALL SELECT tree_audio_hash FROM server_state WHERE tree_audio_hash IS NOT NULL);

-- name: gc_pending
SELECT content_hash FROM assets WHERE condemned_at IS NOT NULL;

-- name: gc_finish  (?1 [hash])
DELETE FROM assets
WHERE condemned_at IS NOT NULL AND content_hash IN (SELECT value FROM json_each(?1));

-- ── Publishing ───────────────────────────────────────────────────────────────

-- name: publish_lease  (?1 token, ?2 until, ?3 now)
UPDATE server_state SET publish_token = ?1, publish_until = ?2
WHERE id = 1 AND (publish_token IS NULL OR publish_until < ?3);

-- name: publish_renew  (?1 token, ?2 until)
UPDATE server_state SET publish_until = ?2 WHERE id = 1 AND publish_token = ?1;

-- name: publish_release  (?1 token)
UPDATE server_state SET publish_token = NULL WHERE id = 1 AND publish_token = ?1;

-- name: publish_book_keys
SELECT slug FROM books;

-- name: publish_rendition_keys
SELECT book_slug, kind FROM renditions;

-- name: publish_edition_keys
SELECT book_slug, rendition, lang FROM editions;

-- What a publish must know of each chapter to decide whether it is current.
-- name: chapter_states
SELECT c.book_slug, c.rendition, c.lang, c.rel_path, c.content_hash, c.render_version,
    c.body_hash, c.asset_hash, c.audio_hash, c.marks_hash, c.audio_voice,
    (c.body_hash IS NULL AND c.asset_hash IS NULL)
        OR (c.body_hash IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.content_hash = c.body_hash))
        OR (c.asset_hash IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.content_hash = c.asset_hash))
        AS content_missing,
    (c.audio_hash IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.content_hash = c.audio_hash))
        OR (c.marks_hash IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.content_hash = c.marks_hash))
        AS audio_dangling
FROM chapters c;

-- name: publish_fence  (?1 expected root, ?2 token, ?3 policy revision, ?4 [hash])
UPDATE server_state SET batch_ok = 1
WHERE id = 1 AND root_hash IS ?1 AND publish_token = ?2 AND policy_revision = ?3
  AND NOT EXISTS (
      SELECT 1 FROM json_each(?4) h
      LEFT JOIN assets a ON a.content_hash = h.value AND a.condemned_at IS NULL
      WHERE a.content_hash IS NULL);

-- The fence for the hashes that do not fit into one parameter.
-- name: publish_fence_more  (?1 [hash])
UPDATE server_state SET batch_ok = 0
WHERE id = 1 AND batch_ok = 1
  AND EXISTS (
      SELECT 1 FROM json_each(?1) h
      LEFT JOIN assets a ON a.content_hash = h.value AND a.condemned_at IS NULL
      WHERE a.content_hash IS NULL);

-- name: publish_drop_books  (?1 [book])
DELETE FROM books WHERE slug IN (SELECT value FROM json_each(?1))
  AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- name: publish_drop_renditions  (?1 [[book, rendition]])
DELETE FROM renditions
WHERE (book_slug, kind) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?1))
  AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- name: publish_drop_editions  (?1 [[book, rendition, lang]])
DELETE FROM editions
WHERE (book_slug, rendition, lang) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?1))
  AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- name: publish_drop_chapters  (?1 [[book, rendition, lang, path]])
DELETE FROM chapters
WHERE (book_slug, rendition, lang, rel_path) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3 FROM json_each(?1))
  AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- `created_at` is set once. `updated_at` moves when the book's subtree does.
-- name: publish_books  (?1 [book], ?2 now)
INSERT INTO books (slug, label, description, tags, collection, author, cover_hash, backdrop_hash,
                   card_backdrop_hash, default_rendition, subtree_hash, created_at, updated_at)
SELECT value ->> 'slug', value ->> 'label', value ->> 'description', value -> 'tags',
       value ->> 'collection', value ->> 'author', value ->> 'cover_hash',
       value ->> 'backdrop_hash', value ->> 'card_backdrop_hash', value ->> 'default_rendition',
       value ->> 'subtree_hash', ?2, ?2
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (slug) DO UPDATE SET
    label = excluded.label, description = excluded.description, tags = excluded.tags,
    collection = excluded.collection, author = excluded.author,
    cover_hash = excluded.cover_hash, backdrop_hash = excluded.backdrop_hash,
    card_backdrop_hash = excluded.card_backdrop_hash,
    default_rendition = excluded.default_rendition,
    created_at = CASE WHEN books.created_at = 0 THEN excluded.created_at
                      ELSE books.created_at END,
    updated_at = CASE WHEN books.updated_at = 0 OR books.subtree_hash <> excluded.subtree_hash
                      THEN excluded.updated_at ELSE books.updated_at END,
    subtree_hash = excluded.subtree_hash;

-- name: publish_renditions  (?1 [[book, kind, label, default lang, voice, manifest, ord]])
INSERT INTO renditions (book_slug, kind, label, default_lang, voice, manifest, ord)
SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, value ->> 6
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (book_slug, kind) DO UPDATE SET
    label = excluded.label, default_lang = excluded.default_lang, voice = excluded.voice,
    manifest = excluded.manifest, ord = excluded.ord;

-- name: publish_editions  (?1 [[book, rendition, lang, label, ord]])
INSERT INTO editions (book_slug, rendition, lang, label, ord)
SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (book_slug, rendition, lang) DO UPDATE SET
    label = excluded.label, ord = excluded.ord;

-- Audio follows the text it was made from: a new text drops it, a new rendering
-- of the same text keeps it. Otherwise marks would name sentences that moved.
-- name: publish_chapters  (?1 [{b,r,l,p,t,c,v,y,n,a}])
INSERT INTO chapters (book_slug, rendition, lang, rel_path, file_type, content_hash,
                      render_version, body_hash, html_bytes, asset_hash)
SELECT value ->> 'b', value ->> 'r', value ->> 'l', value ->> 'p', value ->> 't',
       value ->> 'c', value ->> 'v', value ->> 'y', value ->> 'n', value ->> 'a'
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (book_slug, rendition, lang, rel_path) DO UPDATE SET
    file_type = excluded.file_type, render_version = excluded.render_version,
    body_hash = excluded.body_hash, html_bytes = excluded.html_bytes,
    asset_hash = excluded.asset_hash,
    audio_hash = CASE WHEN chapters.content_hash = excluded.content_hash
                      THEN chapters.audio_hash END,
    marks_hash = CASE WHEN chapters.content_hash = excluded.content_hash
                      THEN chapters.marks_hash END,
    audio_voice = CASE WHEN chapters.content_hash = excluded.content_hash
                       THEN chapters.audio_voice END,
    audio_speech_hash = CASE WHEN chapters.content_hash = excluded.content_hash
                             THEN chapters.audio_speech_hash END,
    body_version = excluded.body_version, resources = excluded.resources,
    content_hash = excluded.content_hash, speech_hash = excluded.speech_hash;

-- name: publish_drop_stale_variants  (?1 [book])
DELETE FROM speech_audio
WHERE book_slug IN (SELECT value FROM json_each(?1))
  AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND content_hash IS NOT (SELECT c.content_hash FROM chapters c
      WHERE c.book_slug = speech_audio.book_slug AND c.rendition = speech_audio.rendition
        AND c.lang = speech_audio.lang AND c.rel_path = speech_audio.rel_path);

-- name: publish_narration  (?1 [[key, kind, lang, text]])
INSERT INTO narration (key, kind, lang, text)
SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (key) DO UPDATE SET
    kind = excluded.kind, lang = excluded.lang, text = excluded.text
WHERE narration.text <> excluded.text OR narration.kind <> excluded.kind
   OR narration.lang <> excluded.lang;

-- name: publish_policies  (?1 [[book, rendition, config]])
INSERT INTO speech_policy (book_slug, rendition, config)
SELECT value ->> 0, value ->> 1, value ->> 2
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (book_slug, rendition) DO UPDATE SET config = excluded.config;

-- name: publish_drop_policies
DELETE FROM speech_policy
WHERE book_slug <> '' AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND (book_slug NOT IN (SELECT slug FROM books)
       OR (rendition <> '' AND NOT EXISTS (
           SELECT 1 FROM renditions r
           WHERE r.book_slug = speech_policy.book_slug AND r.kind = speech_policy.rendition)));

-- name: publish_drop_variants  (?1 [[book, rendition, lang, path, profile]])
DELETE FROM speech_audio
WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND (book_slug, rendition, lang, rel_path, profile) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?1));

-- Forget audio whose object is lost, or whose marks no longer fit the text.
-- name: publish_clear_audio  (?1 [[book, rendition, lang, path, audio hash]])
UPDATE chapters SET audio_hash = NULL, marks_hash = NULL, audio_voice = NULL
WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND (book_slug, rendition, lang, rel_path, audio_hash) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?1));

-- name: publish_audio_voices  (?1 [[book, rendition, lang, path, voice]])
UPDATE chapters SET audio_voice = j.value ->> 4 FROM json_each(?1) j
WHERE book_slug = j.value ->> 0 AND rendition = j.value ->> 1 AND lang = j.value ->> 2
  AND rel_path = j.value ->> 3 AND audio_voice IS NULL AND audio_hash IS NOT NULL
  AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- An identical task keeps its state; a new source or transform runs again.
-- name: publish_audio_tasks  (?1 [[book, rendition, lang, path, content hash, leaf kind, voice]], ?2 now)
INSERT INTO audio_tasks (book_slug, rendition, lang, rel_path, content_hash, leaf_kind, voice,
                         enqueued_at)
SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, value ->> 6, ?2
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (book_slug, rendition, lang, rel_path) DO UPDATE SET
    status = CASE WHEN audio_tasks.content_hash <> excluded.content_hash
                    OR audio_tasks.leaf_kind <> excluded.leaf_kind
                  THEN 'queued' ELSE audio_tasks.status END,
    attempts = CASE WHEN audio_tasks.content_hash <> excluded.content_hash
                      OR audio_tasks.leaf_kind <> excluded.leaf_kind
                    THEN 0 ELSE audio_tasks.attempts END,
    error = CASE WHEN audio_tasks.content_hash <> excluded.content_hash
                   OR audio_tasks.leaf_kind <> excluded.leaf_kind
                 THEN NULL ELSE audio_tasks.error END,
    content_hash = excluded.content_hash, leaf_kind = excluded.leaf_kind, voice = excluded.voice;

-- name: publish_requeue_audio  (?1 [[book, rendition, lang, path]])
UPDATE audio_tasks SET status = 'queued', attempts = 0, error = NULL
WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND (book_slug, rendition, lang, rel_path) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3 FROM json_each(?1));

-- Every publish moves the epoch, so a root and epoch never name two states. The
-- lease stays: the publisher still collects garbage under it.
-- name: publish_move  (?1 root, ?2 now, ?3 text tree hash, ?4 audio tree hash, ?5 policies changed)
UPDATE server_state SET root_hash = ?1, deployed_at = ?2, tree_text_hash = ?3,
    tree_audio_hash = ?4, content_epoch = content_epoch + 1,
    policy_revision = policy_revision + ?5, batch_ok = 0
WHERE id = 1 AND batch_ok = 1;

-- ── Narration policy ─────────────────────────────────────────────────────────

-- name: policy  (?1 book, ?2 rendition)
SELECT policy_revision AS revision,
    (SELECT config FROM speech_policy WHERE book_slug = '' AND rendition = '') AS library,
    (SELECT config FROM speech_policy WHERE book_slug = ?1 AND rendition = '' AND ?1 <> '') AS book,
    (SELECT config FROM speech_policy
     WHERE book_slug = ?1 AND rendition = ?2 AND ?2 <> '') AS rendition,
    (SELECT coalesce(r.voice, a.voice) FROM renditions r
     LEFT JOIN renditions a ON a.book_slug = r.book_slug AND a.kind = 'audio'
     WHERE r.book_slug = ?1 AND r.kind = ?2) AS voice
FROM server_state WHERE id = 1;

-- name: policies
SELECT book_slug, rendition, config FROM speech_policy;

-- name: policy_write  (?1 book, ?2 rendition, ?3 config, ?4 policy revision)
INSERT INTO speech_policy (book_slug, rendition, config)
SELECT ?1, ?2, ?3 FROM server_state WHERE id = 1 AND policy_revision = ?4
ON CONFLICT (book_slug, rendition) DO UPDATE SET config = excluded.config;

-- name: policy_prune  (?1 [[book, rendition, lang, path, profile]], ?2 policy revision)
DELETE FROM speech_audio
WHERE (SELECT policy_revision FROM server_state WHERE id = 1) = ?2
  AND (book_slug, rendition, lang, rel_path, profile) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?1));

-- name: policy_move  (?1 policy revision)
UPDATE server_state SET policy_revision = policy_revision + 1, content_epoch = content_epoch + 1
WHERE id = 1 AND policy_revision = ?1;

-- name: speech_paused
SELECT speech_paused FROM server_state WHERE id = 1;

-- name: speech_pause  (?1 paused)
UPDATE server_state SET speech_paused = ?1 WHERE id = 1;

-- ── Default narration ────────────────────────────────────────────────────────

-- name: audio_tasks
SELECT book_slug, rendition, lang, rel_path, content_hash, leaf_kind, voice, status, priority,
    attempts, automatic
FROM audio_tasks;

-- name: audio_task_rollup
SELECT book_slug,
    count(*) FILTER (WHERE status = 'done') AS done,
    count(*) AS total,
    count(*) FILTER (WHERE status = 'failed') AS failed,
    count(*) FILTER (WHERE status IN ('queued', 'running')) AS pending
FROM audio_tasks GROUP BY book_slug ORDER BY book_slug;

-- name: audio_task_claim  (?1 now, ?2 interactive only)
UPDATE audio_tasks SET status = 'running', started_at = ?1, attempts = attempts + 1
WHERE (book_slug, rendition, lang, rel_path) = (
    SELECT book_slug, rendition, lang, rel_path FROM audio_tasks
    WHERE status = 'queued' AND (?2 = 0 OR priority >= 100)
      AND (priority >= 100 OR (SELECT speech_paused FROM server_state WHERE id = 1) = 0)
    ORDER BY priority DESC, enqueued_at, book_slug, rendition, lang, rel_path LIMIT 1)
RETURNING book_slug, rendition, lang, rel_path, content_hash, leaf_kind, voice, status, priority,
    attempts, automatic;

-- name: audio_task_drop  (?1..?4 key, ?5 attempts)
DELETE FROM audio_tasks
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
  AND status = 'running' AND attempts = ?5;

-- name: audio_task_finish  (?1..?4 key, ?5 content hash, ?6 leaf kind, ?7 now)
UPDATE audio_tasks SET status = 'done', finished_at = ?7, error = NULL
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
  AND status = 'running' AND content_hash = ?5 AND leaf_kind = ?6;

-- name: audio_task_fail  (?1..?4 key, ?5 content hash, ?6 leaf kind, ?7 now, ?8 error, ?9 max attempts)
UPDATE audio_tasks SET status = CASE WHEN attempts >= ?9 THEN 'failed' ELSE 'queued' END,
    error = ?8, finished_at = ?7
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
  AND status = 'running' AND content_hash = ?5 AND leaf_kind = ?6;

-- name: audio_task_requeue_running
UPDATE audio_tasks SET status = 'queued', started_at = NULL WHERE status = 'running';

-- name: audio_task_revive  (?1 max attempts, ?2 silent error, ?3 finished before, ?4 enqueued after)
UPDATE audio_tasks SET status = 'queued', attempts = ?1 - 1, started_at = NULL
WHERE status = 'failed' AND error IS NOT ?2 AND finished_at <= ?3 AND enqueued_at >= ?4;

-- name: audio_task_retry  (?1 book or null)
UPDATE audio_tasks SET status = 'queued', attempts = 0, error = NULL
WHERE status = 'failed' AND (?1 IS NULL OR book_slug = ?1);

-- The epoch moves with the audio, because the manifest lists it.
-- name: audio_bake_epoch  (?1..?4 key, ?5 content hash, ?6 voice, ?7 policy revision)
UPDATE server_state SET content_epoch = content_epoch + 1
WHERE id = 1 AND batch_ok = 1 AND policy_revision = ?7
  AND EXISTS (SELECT 1 FROM chapters
      WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
        AND content_hash = ?5
        AND (audio_hash IS NULL OR marks_hash IS NULL OR audio_voice IS NOT ?6));

-- name: audio_bake  (?1..?4 key, ?5 content hash, ?6 voice, ?7 policy revision, ?8 audio, ?9 marks)
UPDATE chapters SET audio_hash = ?8, marks_hash = ?9, audio_voice = ?6
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND content_hash = ?5
  AND (audio_hash IS NULL OR marks_hash IS NULL OR audio_voice IS NOT ?6)
  AND (SELECT batch_ok AND policy_revision = ?7 FROM server_state WHERE id = 1);

-- ── Voice variants ───────────────────────────────────────────────────────────

-- name: speech_sources  (?1 book)
SELECT c.rendition, c.lang, c.rel_path, c.audio_voice, c.audio_hash, c.marks_hash,
    a.size AS audio_size, t.voice AS task_voice, t.status AS task_status
FROM chapters c
LEFT JOIN assets a ON a.content_hash = c.audio_hash
LEFT JOIN audio_tasks t ON t.book_slug = c.book_slug AND t.rendition = c.rendition
    AND t.lang = c.lang AND t.rel_path = c.rel_path AND t.content_hash = c.content_hash
WHERE c.book_slug = ?1 AND c.file_type = 'markdown'
ORDER BY c.rendition, c.lang, c.rel_path;

-- name: speech_assets  (?1 book or null)
SELECT s.book_slug, s.rendition, s.lang, s.rel_path, s.profile, s.recipe, s.content_hash,
    s.status, s.priority, s.attempts, s.audio_hash, s.marks_hash,
    a.size AS audio_size, m.size AS marks_size
FROM speech_audio s
JOIN chapters c USING (book_slug, rendition, lang, rel_path)
LEFT JOIN assets a ON a.content_hash = s.audio_hash
LEFT JOIN assets m ON m.content_hash = s.marks_hash
WHERE c.content_hash = s.content_hash AND (?1 IS NULL OR s.book_slug = ?1)
ORDER BY s.book_slug, s.rendition, s.lang, s.rel_path, s.profile;

-- name: speech_variants  (?1 book or null, ?2 rendition or null)
SELECT book_slug, rendition, lang, rel_path, profile, recipe FROM speech_audio
WHERE (?1 IS NULL OR book_slug = ?1) AND (?2 IS NULL OR rendition = ?2);

-- What a request for a voice must know of the chapter and its default task.
-- name: speech_request  (?1..?4 key, ?5 content hash, ?6 encoded recipe)
SELECT
    EXISTS (SELECT 1 FROM chapters
        WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
          AND content_hash = ?5 AND audio_voice = ?6
          AND audio_hash IS NOT NULL AND marks_hash IS NOT NULL) AS baked,
    (SELECT status FROM audio_tasks
        WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
          AND content_hash = ?5 AND voice = ?6) AS task_status;

-- name: audio_task_promote  (?1..?4 key, ?5 content hash, ?6 voice, ?7 priority, ?8 policy revision)
UPDATE audio_tasks SET priority = max(priority, ?7)
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
  AND content_hash = ?5 AND voice = ?6 AND status IN ('queued', 'running')
  AND (SELECT policy_revision FROM server_state WHERE id = 1) = ?8;

-- name: speech_enqueue  (?1..?4 key, ?5 profile, ?6 recipe, ?7 content hash, ?8 priority, ?9 policy revision)
INSERT INTO speech_audio (book_slug, rendition, lang, rel_path, profile, recipe, content_hash,
                          priority)
SELECT book_slug, rendition, lang, rel_path, ?5, ?6, content_hash, ?8 FROM chapters
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND content_hash = ?7
  AND (SELECT policy_revision FROM server_state WHERE id = 1) = ?9
ON CONFLICT (book_slug, rendition, lang, rel_path, profile) DO UPDATE SET
    content_hash = excluded.content_hash, status = 'queued', attempts = speech_audio.attempts + 1,
    lease_until = NULL, error = NULL, audio_hash = NULL, marks_hash = NULL,
    priority = excluded.priority
WHERE speech_audio.content_hash <> excluded.content_hash
   OR (speech_audio.status = 'failed' AND ?8 >= 100);

-- The chapter that was asked for comes first, then the rest of its book.
-- name: speech_promote  (?1..?4 key, ?5 profile, ?6 policy revision)
UPDATE speech_audio SET priority = max(priority,
    CASE WHEN rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5 THEN 100 ELSE 50 END)
WHERE book_slug = ?1 AND status = 'queued'
  AND (SELECT policy_revision FROM server_state WHERE id = 1) = ?6;

-- name: speech_claim  (?1 now, ?2 interactive only)
UPDATE speech_audio SET status = 'running', attempts = attempts + 1, lease_until = ?1 + 120000
WHERE (book_slug, rendition, lang, rel_path, profile) = (
    SELECT s.book_slug, s.rendition, s.lang, s.rel_path, s.profile
    FROM speech_audio s JOIN chapters c USING (book_slug, rendition, lang, rel_path)
    WHERE s.content_hash = c.content_hash AND (?2 = 0 OR s.priority >= 100)
      AND (s.priority >= 100 OR (SELECT speech_paused FROM server_state WHERE id = 1) = 0)
      AND (s.status = 'queued' OR (s.status = 'running' AND s.lease_until < ?1))
    ORDER BY s.priority DESC, s.attempts, s.book_slug, s.rel_path, s.rendition, s.lang, s.profile
    LIMIT 1)
RETURNING book_slug, rendition, lang, rel_path, profile, recipe, content_hash, status, priority,
    attempts, audio_hash, marks_hash, NULL AS audio_size, NULL AS marks_size;

-- name: speech_drop  (?1..?5 key, ?6 attempts)
DELETE FROM speech_audio
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5
  AND status = 'running' AND attempts = ?6;

-- name: speech_renew  (?1..?5 key, ?6 content hash, ?7 attempts, ?8 now)
UPDATE speech_audio SET lease_until = ?8 + 120000
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5
  AND content_hash = ?6 AND attempts = ?7 AND status = 'running';

-- The result of a job, in one batch. `attempts` is the token of a claim: a
-- later claim has a higher one, so a worker whose lease ended changes nothing.
-- name: speech_finish_chapter  (?1..?5 key, ?6 content hash, ?7 attempts, ?8 policy revision, ?9 audio, ?10 marks, ?11 voice)
UPDATE chapters SET audio_hash = ?9, marks_hash = ?10, audio_voice = ?11
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND content_hash = ?6
  AND (SELECT batch_ok AND policy_revision = ?8 FROM server_state WHERE id = 1)
  AND EXISTS (SELECT 1 FROM speech_audio s
      WHERE s.book_slug = ?1 AND s.rendition = ?2 AND s.lang = ?3 AND s.rel_path = ?4
        AND s.profile = ?5 AND s.content_hash = ?6 AND s.attempts = ?7 AND s.status = 'running');

-- name: speech_finish_task  (?1..?5 key, ?6 content hash, ?7 attempts, ?8 policy revision, ?9 voice)
UPDATE audio_tasks SET voice = ?9, status = 'done', error = NULL
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND content_hash = ?6
  AND (SELECT batch_ok AND policy_revision = ?8 FROM server_state WHERE id = 1)
  AND EXISTS (SELECT 1 FROM speech_audio s
      JOIN chapters c USING (book_slug, rendition, lang, rel_path)
      WHERE s.book_slug = ?1 AND s.rendition = ?2 AND s.lang = ?3 AND s.rel_path = ?4
        AND s.profile = ?5 AND s.content_hash = ?6 AND s.attempts = ?7 AND s.status = 'running'
        AND c.content_hash = s.content_hash);

-- name: speech_finish_epoch  (?1..?5 key, ?6 content hash, ?7 attempts, ?8 policy revision)
UPDATE server_state SET content_epoch = content_epoch + 1
WHERE id = 1 AND batch_ok = 1 AND policy_revision = ?8
  AND EXISTS (SELECT 1 FROM speech_audio s
      JOIN chapters c USING (book_slug, rendition, lang, rel_path)
      WHERE s.book_slug = ?1 AND s.rendition = ?2 AND s.lang = ?3 AND s.rel_path = ?4
        AND s.profile = ?5 AND s.content_hash = ?6 AND s.attempts = ?7 AND s.status = 'running'
        AND c.content_hash = s.content_hash);

-- name: speech_finish  (?1..?5 key, ?6 content hash, ?7 attempts, ?8 policy revision, ?9 audio, ?10 marks, ?11 error)
UPDATE speech_audio SET audio_hash = ?9, marks_hash = ?10, error = ?11, lease_until = NULL,
    status = CASE WHEN ?11 IS NULL THEN 'ready' ELSE 'failed' END
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5
  AND content_hash = ?6 AND attempts = ?7 AND status = 'running'
  AND (SELECT batch_ok AND policy_revision = ?8 FROM server_state WHERE id = 1)
  AND content_hash = (SELECT c.content_hash FROM chapters c
      WHERE c.book_slug = ?1 AND c.rendition = ?2 AND c.lang = ?3 AND c.rel_path = ?4);

-- ── Automatic preparation ────────────────────────────────────────────────────

-- One page of chapters with the preparation state stored for them. Queue state
-- is only returned where it can still change the decision.
-- name: preparation_page  (?1..?4 key to start after)
SELECT c.*,
    p.content_hash = c.content_hash AS prepared_current,
    p.profile AS prepared_profile,
    p.ready AS prepared_ready,
    t.voice AS task_voice,
    t.status AS task_status,
    coalesce(p.ready = 0 AND EXISTS (
        SELECT 1 FROM speech_audio s
        WHERE s.book_slug = c.book_slug AND s.rendition = c.rendition AND s.lang = c.lang
          AND s.rel_path = c.rel_path AND s.profile = p.profile
          AND s.content_hash = c.content_hash), 0) AS has_variant,
    (p.book_slug IS NULL AND EXISTS (
        SELECT 1 FROM speech_audio s
        WHERE s.book_slug = c.book_slug AND s.rendition = c.rendition AND s.lang = c.lang
          AND s.rel_path = c.rel_path AND s.priority < 100 AND s.status = 'queued'))
        AS has_automatic_variant
FROM (
    SELECT book_slug, rendition, lang, rel_path, file_type, body_hash, asset_hash, audio_hash,
        marks_hash, content_hash, render_version, audio_voice
    FROM chapters
    WHERE file_type = 'markdown' AND (book_slug, rendition, lang, rel_path) > (?1, ?2, ?3, ?4)
    ORDER BY book_slug, rendition, lang, rel_path LIMIT 32) c
LEFT JOIN speech_preparation p ON p.book_slug = c.book_slug AND p.rendition = c.rendition
    AND p.lang = c.lang AND p.rel_path = c.rel_path
LEFT JOIN audio_tasks t ON t.book_slug = c.book_slug AND t.rendition = c.rendition
    AND t.lang = c.lang AND t.rel_path = c.rel_path AND t.content_hash = c.content_hash
    AND p.ready = 0
ORDER BY c.book_slug, c.rendition, c.lang, c.rel_path;

-- name: preparation_drop_variants  (?1..?4 key, ?5 policy revision)
DELETE FROM speech_audio
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
  AND priority < 100 AND status = 'queued'
  AND (SELECT policy_revision FROM server_state WHERE id = 1) = ?5;

-- name: preparation_drop  (?1..?4 key, ?5 policy revision)
DELETE FROM speech_preparation
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
  AND (SELECT policy_revision FROM server_state WHERE id = 1) = ?5;

-- name: preparation_put  (?1..?4 key, ?5 content hash, ?6 profile, ?7 ready, ?8 policy revision)
INSERT INTO speech_preparation (book_slug, rendition, lang, rel_path, content_hash, profile, ready)
SELECT book_slug, rendition, lang, rel_path, content_hash, ?6, ?7 FROM chapters
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND content_hash = ?5
  AND (SELECT policy_revision FROM server_state WHERE id = 1) = ?8
ON CONFLICT (book_slug, rendition, lang, rel_path) DO UPDATE SET
    content_hash = excluded.content_hash, profile = excluded.profile, ready = excluded.ready
WHERE (speech_preparation.content_hash, speech_preparation.profile, speech_preparation.ready)
   IS NOT (excluded.content_hash, excluded.profile, excluded.ready);

-- A failed or running task stays; only a new source or voice, or a finished
-- task whose audio is gone, starts new work.
-- name: preparation_enqueue  (?1..?4 key, ?5 content hash, ?6 leaf kind, ?7 voice, ?8 now, ?9 policy revision)
INSERT INTO audio_tasks (book_slug, rendition, lang, rel_path, content_hash, leaf_kind, voice,
                         enqueued_at, automatic)
SELECT book_slug, rendition, lang, rel_path, content_hash, ?6, ?7, ?8, 1 FROM chapters
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND content_hash = ?5
  AND (audio_hash IS NULL OR marks_hash IS NULL OR audio_voice IS NOT ?7)
  AND (SELECT policy_revision FROM server_state WHERE id = 1) = ?9
ON CONFLICT (book_slug, rendition, lang, rel_path) DO UPDATE SET
    content_hash = excluded.content_hash, leaf_kind = excluded.leaf_kind, voice = excluded.voice,
    status = 'queued', attempts = 0, error = NULL, automatic = 1, priority = 0
WHERE audio_tasks.content_hash <> excluded.content_hash OR audio_tasks.voice <> excluded.voice
   OR audio_tasks.status = 'done';

-- name: preparation_counts
SELECT count(*) AS total,
    count(*) FILTER (WHERE p.ready = 1 OR s.status = 'ready') AS ready,
    count(*) FILTER (WHERE p.ready = 0 AND coalesce(s.status, t.status) = 'running') AS running,
    count(*) FILTER (WHERE p.ready = 0 AND coalesce(s.status, t.status) = 'failed') AS failed
FROM speech_preparation p
JOIN chapters c USING (book_slug, rendition, lang, rel_path)
LEFT JOIN speech_audio s ON s.book_slug = p.book_slug AND s.rendition = p.rendition
    AND s.lang = p.lang AND s.rel_path = p.rel_path AND s.profile = p.profile
    AND s.content_hash = p.content_hash
LEFT JOIN audio_tasks t ON t.book_slug = p.book_slug AND t.rendition = p.rendition
    AND t.lang = p.lang AND t.rel_path = p.rel_path AND t.content_hash = p.content_hash
WHERE p.content_hash = c.content_hash;

-- ── Reader state ─────────────────────────────────────────────────────────────

-- name: progress_put  (?1 path, ?2 scroll, ?3 min(client time, now), ?4 device, ?5 block or null, ?6 share of the block or null)
INSERT INTO progress (path, scroll, updated_at, device, block, block_share)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT (path) DO UPDATE SET scroll = excluded.scroll, updated_at = excluded.updated_at,
    device = excluded.device, block = excluded.block, block_share = excluded.block_share,
    prev_scroll = CASE WHEN progress.device <> excluded.device THEN progress.scroll
                       ELSE progress.prev_scroll END,
    prev_block = CASE WHEN progress.device <> excluded.device THEN progress.block
                      ELSE progress.prev_block END,
    prev_block_share = CASE WHEN progress.device <> excluded.device THEN progress.block_share
                            ELSE progress.prev_block_share END,
    prev_at = CASE WHEN progress.device <> excluded.device THEN progress.updated_at
                   ELSE progress.prev_at END
WHERE progress.updated_at <= excluded.updated_at;

-- '0' is the character after '/', so this is a literal prefix match on the key.
-- name: progress_book  (?1 slug)
SELECT path, scroll, updated_at FROM progress
WHERE path = ?1 OR (path >= ?1 || '/' AND path < ?1 || '0') ORDER BY updated_at DESC, path;

-- The newest text chapter and the newest audio chapter of each book.
-- name: progress_recent
SELECT path, scroll, updated_at FROM (
    SELECT path, scroll, updated_at, row_number() OVER (
        PARTITION BY substr(path, 1, instr(path || '/', '/') - 1),
                     substr(path, -10) = '.spoken.md'
        ORDER BY updated_at DESC, path) AS n FROM progress)
WHERE n = 1 ORDER BY updated_at DESC, path;

-- name: progress_all
SELECT path, scroll, updated_at FROM progress ORDER BY path;

-- name: settings
SELECT key, value, updated_at FROM settings ORDER BY key;

-- name: settings_put  (?1 key, ?2 value, ?3 min(client time, now))
INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
WHERE settings.updated_at <= excluded.updated_at;

-- name: library
SELECT revision, snapshot FROM library_state WHERE id = 1;

-- name: library_create  (?1 snapshot)
INSERT INTO library_state (id, revision, snapshot) VALUES (1, 0, ?1) ON CONFLICT (id) DO NOTHING;

-- name: library_books
SELECT slug, collection FROM books ORDER BY slug;

-- name: library_archived  (?1 revision)
SELECT snapshot FROM library_history WHERE revision = ?1;

-- name: library_history
SELECT revision, snapshot, created_at FROM library_history ORDER BY revision;

-- name: library_archive  (?1 expected revision, ?2 now)
INSERT INTO library_history (revision, snapshot, created_at)
SELECT revision, snapshot, ?2 FROM library_state WHERE id = 1 AND revision = ?1;

-- name: library_swap  (?1 expected revision, ?2 next revision, ?3 snapshot)
UPDATE library_state SET revision = ?2, snapshot = ?3 WHERE id = 1 AND revision = ?1;

-- ── Import from an earlier version ───────────────────────────────────────────

-- name: import_clear
DELETE FROM speech_policy;

-- name: import_state  (?1 root, ?2 epoch, ?3 deployed at, ?4 paused, ?5 text tree, ?6 audio tree)
UPDATE server_state SET root_hash = ?1, content_epoch = ?2, deployed_at = ?3, speech_paused = ?4,
    tree_text_hash = ?5, tree_audio_hash = ?6
WHERE id = 1;

-- name: import_assets
SELECT content_hash, mime, size FROM assets ORDER BY content_hash;

-- name: import_unregistered  (D1 takes at most five terms in one compound SELECT)
SELECT DISTINCT item.value AS hash FROM (
    SELECT json_array(body_hash, asset_hash, audio_hash, marks_hash) AS hashes FROM chapters
    UNION ALL SELECT json_array(cover_hash, backdrop_hash, card_backdrop_hash) FROM books
    UNION ALL SELECT json_array(audio_hash, marks_hash) FROM speech_audio) AS named,
    json_each(named.hashes) AS item
WHERE item.value IS NOT NULL AND item.value NOT IN (SELECT content_hash FROM assets)
ORDER BY hash;

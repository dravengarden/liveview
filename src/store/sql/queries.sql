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
    marks_hash, content_hash, render_version, audio_voice, speech_hash
FROM chapters WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4;

-- A version 2 page is additional. body_hash still names the original body.
-- Every value in resources is a registered hash, including the new body.
-- name: has_documents
SELECT 1 FROM chapters WHERE body_version = 2 LIMIT 1;

-- name: document_states
SELECT book_slug, rendition, lang, rel_path, content_hash, resources,
    EXISTS(SELECT 1 FROM json_each(resources) r
        LEFT JOIN assets a ON a.content_hash = r.value AND a.condemned_at IS NULL
        WHERE a.content_hash IS NULL) AS missing
FROM chapters WHERE body_version = 2;

-- name: document_hash  (?1 book, ?2 rendition, ?3 lang, ?4 path, ?5 fallback)
SELECT resources ->> 'body' FROM chapters
WHERE book_slug = ?1 AND rendition = ?2 AND lang IN (?3, ?5) AND rel_path = ?4
ORDER BY lang = ?3 DESC LIMIT 1;

-- name: document_resources  (?1 optional book)
SELECT c.book_slug, c.rendition, c.lang, c.rel_path, r.key AS name, r.value AS hash,
       a.size AS bytes, a.mime
FROM chapters c, json_each(c.resources) r
LEFT JOIN assets a ON a.content_hash = r.value AND a.condemned_at IS NULL
WHERE c.body_version = 2 AND (?1 IS NULL OR c.book_slug = ?1)
ORDER BY c.book_slug, c.rendition, c.lang, c.rel_path, r.key;

-- name: tree_hash  (?1 rendition)
SELECT CASE ?1 WHEN 'text' THEN tree_text_hash WHEN 'audio' THEN tree_audio_hash END
FROM server_state WHERE id = 1;

-- name: state
SELECT root_hash, content_epoch, deployed_at, policy_revision, publish_token
FROM server_state WHERE id = 1;

-- A finished job is gone, so a chapter with audio and no job is done.
-- name: manifest_chapters  (?1 book)
SELECT c.rendition, c.lang, c.rel_path, c.content_hash, c.file_type, c.audio_hash, c.marks_hash,
    aa.size AS audio_size, aa.mime AS audio_mime, am.mime AS marks_mime, am.size AS marks_size, c.asset_hash, ab.size AS asset_size,
    coalesce(j.status, CASE WHEN c.audio_hash IS NOT NULL THEN 'done' END) AS status
FROM chapters c
LEFT JOIN assets aa ON aa.content_hash = c.audio_hash
LEFT JOIN assets ab ON ab.content_hash = c.asset_hash
LEFT JOIN assets am ON am.content_hash = c.marks_hash
LEFT JOIN speech_jobs j ON j.book_slug = c.book_slug AND j.rendition = c.rendition
    AND j.lang = c.lang AND j.rel_path = c.rel_path AND j.profile = ''
WHERE c.book_slug = ?1 ORDER BY c.rendition, c.lang, c.rel_path;

-- name: dag_chapters
SELECT c.book_slug, c.rendition, c.lang, c.rel_path, c.content_hash, c.render_version,
    c.file_type, c.html_bytes, c.audio_hash, aa.size AS audio_size,
    c.marks_hash, am.mime AS marks_mime, am.size AS marks_size, c.asset_hash, ab.size AS asset_size, r.default_lang
FROM chapters c
LEFT JOIN renditions r ON r.book_slug = c.book_slug AND r.kind = c.rendition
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
  AND content_hash NOT IN (SELECT r.value FROM chapters c, json_each(c.resources) r)
  AND content_hash NOT IN (
      SELECT tree_text_hash FROM server_state WHERE tree_text_hash IS NOT NULL
      UNION ALL SELECT tree_audio_hash FROM server_state WHERE tree_audio_hash IS NOT NULL);

-- name: gc_pending
SELECT content_hash FROM assets WHERE condemned_at IS NOT NULL;

-- name: gc_finish  (?1 [hash])
DELETE FROM assets
WHERE condemned_at IS NOT NULL AND content_hash IN (SELECT value FROM json_each(?1));

-- name: script_hashes
SELECT DISTINCT speech_hash FROM chapters WHERE speech_hash IS NOT NULL;

-- ── Publishing ───────────────────────────────────────────────────────────────

-- name: publish_lease  (?1 token, ?2 until, ?3 now)
UPDATE server_state SET publish_token = ?1, publish_until = ?2
WHERE id = 1 AND (publish_token IS NULL OR publish_until < ?3);

-- name: publish_renew  (?1 token, ?2 until)
UPDATE server_state SET publish_until = ?2 WHERE id = 1 AND publish_token = ?1;

-- name: publish_release  (?1 token)
UPDATE server_state SET publish_token = NULL WHERE id = 1 AND publish_token = ?1;

-- name: published_subtrees
SELECT slug, subtree_hash FROM books;

-- name: publish_book_keys
SELECT slug FROM books;

-- name: publish_rendition_keys
SELECT book_slug, kind FROM renditions;

-- name: publish_edition_keys
SELECT book_slug, rendition, lang FROM editions;

-- What a publish must know of each chapter to decide whether it is current.
-- name: chapter_states
SELECT c.book_slug, c.rendition, c.lang, c.rel_path, c.content_hash, c.render_version,
    c.body_hash, c.asset_hash, c.audio_hash, c.marks_hash, c.speech_hash,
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

-- `created_at` and the audio switch are set once. `updated_at` moves when the book's subtree does.
-- name: publish_books  (?1 [book], ?2 now)
INSERT INTO books (slug, label, description, tags, collection, author, cover_hash, backdrop_hash,
                   card_backdrop_hash, default_rendition, subtree_hash, pack_hash, audio_on,
                   created_at, updated_at)
SELECT value ->> 'slug', value ->> 'label', value ->> 'description', value -> 'tags',
       value ->> 'collection', value ->> 'author', value ->> 'cover_hash',
       value ->> 'backdrop_hash', value ->> 'card_backdrop_hash', value ->> 'default_rendition',
       value ->> 'subtree_hash', value ->> 'pack_hash', value ->> 'audio_on', ?2, ?2
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (slug) DO UPDATE SET
    label = excluded.label, description = excluded.description, tags = excluded.tags,
    collection = excluded.collection, author = excluded.author,
    cover_hash = excluded.cover_hash, backdrop_hash = excluded.backdrop_hash,
    card_backdrop_hash = excluded.card_backdrop_hash,
    default_rendition = excluded.default_rendition,
    pack_hash = excluded.pack_hash,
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

-- Audio follows what it says. It stays when the text is the same, or when a new
-- text says the same in the same units. Otherwise its marks would name sentences
-- that moved.
-- name: publish_chapters  (?1 [{b,r,l,p,t,c,v,y,n,a,s}])
INSERT INTO chapters (book_slug, rendition, lang, rel_path, file_type, content_hash,
                      render_version, body_hash, html_bytes, asset_hash, speech_hash)
SELECT value ->> 'b', value ->> 'r', value ->> 'l', value ->> 'p', value ->> 't',
       value ->> 'c', value ->> 'v', value ->> 'y', value ->> 'n', value ->> 'a',
       value ->> 's'
FROM json_each(?1) WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
ON CONFLICT (book_slug, rendition, lang, rel_path) DO UPDATE SET
    file_type = excluded.file_type, render_version = excluded.render_version,
    body_hash = excluded.body_hash, html_bytes = excluded.html_bytes,
    asset_hash = excluded.asset_hash,
    audio_hash = CASE
        WHEN chapters.content_hash = excluded.content_hash
            OR chapters.audio_speech_hash = excluded.speech_hash
        THEN chapters.audio_hash END,
    marks_hash = CASE
        WHEN chapters.content_hash = excluded.content_hash
            OR chapters.audio_speech_hash = excluded.speech_hash
        THEN chapters.marks_hash END,
    audio_voice = CASE
        WHEN chapters.content_hash = excluded.content_hash
            OR chapters.audio_speech_hash = excluded.speech_hash
        THEN chapters.audio_voice END,
    audio_speech_hash = CASE
        WHEN chapters.content_hash = excluded.content_hash
            OR chapters.audio_speech_hash = excluded.speech_hash
        THEN chapters.audio_speech_hash END,
    body_version = excluded.body_version, resources = excluded.resources,
    content_hash = excluded.content_hash, speech_hash = excluded.speech_hash;

-- Finished external recordings have no local synthesis recipe. A late
-- result must not overwrite the imported default after the batch commits.
-- name: publish_recordings  (?1 [[chapter key, audio, bundle]])
UPDATE chapters SET audio_hash = j.value ->> 1, marks_hash = j.value ->> 2,
    audio_speech_hash = chapters.speech_hash, audio_voice = NULL
FROM json_each(?1) AS j
WHERE (book_slug, rendition, lang, rel_path) = (
    j.value ->> '$[0][0]', j.value ->> '$[0][1]', j.value ->> '$[0][2]', j.value ->> '$[0][3]')
    AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- name: publish_cancel_recorded  (?1 [[chapter key, audio, bundle]])
DELETE FROM speech_jobs WHERE profile = '' AND (book_slug, rendition, lang, rel_path) IN (
    SELECT value ->> '$[0][0]', value ->> '$[0][1]', value ->> '$[0][2]', value ->> '$[0][3]'
    FROM json_each(?1))
    AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- name: publish_documents  (?1 [[chapter key, map of name to hash]])
UPDATE chapters SET
    body_version = CASE WHEN j.value ->> 1 = '{}' THEN 1 ELSE 2 END,
    resources = CASE WHEN j.value ->> 1 = '{}' THEN '[]' ELSE j.value ->> 1 END
FROM json_each(?1) j
WHERE (book_slug, rendition, lang, rel_path) = (
    j.value ->> '$[0][0]', j.value ->> '$[0][1]', j.value ->> '$[0][2]', j.value ->> '$[0][3]')
    AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- Another script for the same text, after an edit of its narration.
-- name: publish_scripts  (?1 [[book, rendition, lang, path, speech hash]])
UPDATE chapters SET speech_hash = j.value ->> 4 FROM json_each(?1) j
WHERE book_slug = j.value ->> 0 AND rendition = j.value ->> 1 AND lang = j.value ->> 2
  AND rel_path = j.value ->> 3 AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1;

-- A job belongs to the script it says. Another script ends it.
-- name: publish_drop_stale_jobs  (?1 [book])
DELETE FROM speech_jobs
WHERE book_slug IN (SELECT value FROM json_each(?1))
  AND (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND speech_hash IS NOT (SELECT c.speech_hash FROM chapters c
      WHERE c.book_slug = speech_jobs.book_slug AND c.rendition = speech_jobs.rendition
        AND c.lang = speech_jobs.lang AND c.rel_path = speech_jobs.rel_path);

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
DELETE FROM speech_jobs
WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND (book_slug, rendition, lang, rel_path, profile) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?1));

-- Forget audio whose object is lost.
-- name: publish_clear_audio  (?1 [[book, rendition, lang, path, audio hash]])
UPDATE chapters SET audio_hash = NULL, marks_hash = NULL, audio_voice = NULL,
    audio_speech_hash = NULL
WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND (book_slug, rendition, lang, rel_path, audio_hash) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?1));

-- Audio that does not fit its text any more is made again, where audio is made
-- at all. Until then the old one plays.
-- name: publish_remake_audio  (?1 [[book, rendition, lang, path, audio hash]])
UPDATE chapters SET audio_speech_hash = NULL
WHERE (SELECT batch_ok FROM server_state WHERE id = 1) = 1
  AND (book_slug, rendition, lang, rel_path, audio_hash) IN (
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?1))
  AND (SELECT audio_on FROM books WHERE slug = chapters.book_slug) = 1;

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
DELETE FROM speech_jobs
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

-- name: speech_variants  (?1 book or null, ?2 rendition or null)
SELECT book_slug, rendition, lang, rel_path, profile, recipe FROM speech_jobs
WHERE profile <> '' AND (?1 IS NULL OR book_slug = ?1) AND (?2 IS NULL OR rendition = ?2);

-- ── The audio of a book ──────────────────────────────────────────────────────

-- name: audio_on  (?1 book)
SELECT audio_on FROM books WHERE slug = ?1;

-- A choice, in one batch. A choice older than the last one changes nothing, and
-- each statement proves that itself.
-- name: audio_switch_epoch  (?1 book, ?2 on, ?3 when)
UPDATE server_state SET content_epoch = content_epoch + 1
WHERE id = 1 AND EXISTS (
    SELECT 1 FROM books WHERE slug = ?1 AND audio_set_at <= ?3 AND audio_on <> ?2);

-- name: audio_switch  (?1 book, ?2 on, ?3 when)
UPDATE books SET audio_on = ?2, audio_set_at = ?3 WHERE slug = ?1 AND audio_set_at <= ?3;

-- Switching off ends the work and keeps what it made.
-- name: audio_drop_unfinished  (?1 book)
DELETE FROM speech_jobs WHERE book_slug = ?1 AND status <> 'ready'
  AND (SELECT audio_on FROM books WHERE slug = ?1) = 0;

-- Switching on gives what failed another try.
-- name: audio_retry  (?1 book, ?2 when)
UPDATE speech_jobs SET status = 'queued', attempts = 0, error = NULL
WHERE book_slug = ?1 AND status = 'failed' AND EXISTS (
    SELECT 1 FROM books WHERE slug = ?1 AND audio_on = 1 AND audio_set_at = ?2);

-- name: epoch_move
UPDATE server_state SET content_epoch = content_epoch + 1 WHERE id = 1;

-- The chapters that have no audio, or audio of another script, and no job. The
-- chapters of a book that is off are not read at all.
-- name: audio_missing  (?1 book or null)
SELECT c.book_slug, c.rendition, c.lang, c.rel_path, c.speech_hash
FROM books b CROSS JOIN chapters c ON c.book_slug = b.slug
WHERE b.audio_on = 1 AND (?1 IS NULL OR b.slug = ?1)
  AND c.file_type = 'markdown' AND c.speech_hash IS NOT NULL
  AND (c.audio_hash IS NULL OR c.audio_speech_hash IS NOT c.speech_hash)
  AND NOT EXISTS (SELECT 1 FROM speech_jobs j
      WHERE j.book_slug = c.book_slug AND j.rendition = c.rendition AND j.lang = c.lang
        AND j.rel_path = c.rel_path AND j.profile = '')
ORDER BY c.book_slug, c.rendition, c.lang, c.rel_path;

-- The chapters that have audio, or a job for it, in books that are on.
-- name: audio_made  (?1 book or null, ?2 rendition or null)
SELECT c.book_slug, c.rendition, c.lang, c.rel_path, c.speech_hash
FROM books b CROSS JOIN chapters c ON c.book_slug = b.slug
WHERE b.audio_on = 1 AND (?1 IS NULL OR b.slug = ?1) AND (?2 IS NULL OR c.rendition = ?2)
  AND c.file_type = 'markdown' AND c.speech_hash IS NOT NULL
  AND (c.audio_hash IS NOT NULL OR EXISTS (SELECT 1 FROM speech_jobs j
      WHERE j.book_slug = c.book_slug AND j.rendition = c.rendition AND j.lang = c.lang
        AND j.rel_path = c.rel_path AND j.profile = ''))
ORDER BY c.book_slug, c.rendition, c.lang, c.rel_path;

-- The voice that a rendition names, or else the audiobook of the same book.
-- name: rendition_voices
SELECT r.book_slug, r.kind, coalesce(r.voice, a.voice) AS voice FROM renditions r
LEFT JOIN renditions a ON a.book_slug = r.book_slug AND a.kind = 'audio';

-- name: audio_rollup
SELECT c.book_slug,
    count(*) FILTER (WHERE j.status IS NULL) AS done,
    count(*) AS total,
    count(*) FILTER (WHERE j.status = 'failed') AS failed,
    count(*) FILTER (WHERE j.status IN ('queued', 'running')) AS pending
FROM chapters c
LEFT JOIN speech_jobs j ON j.book_slug = c.book_slug AND j.rendition = c.rendition
    AND j.lang = c.lang AND j.rel_path = c.rel_path AND j.profile = ''
WHERE c.audio_hash IS NOT NULL OR j.status IS NOT NULL
GROUP BY c.book_slug ORDER BY c.book_slug;

-- name: preparation_counts
SELECT count(*) AS total,
    count(*) FILTER (WHERE j.status IS NULL AND c.audio_hash IS NOT NULL) AS ready,
    count(*) FILTER (WHERE j.status = 'running') AS running,
    count(*) FILTER (WHERE j.status = 'failed') AS failed
FROM books b CROSS JOIN chapters c ON c.book_slug = b.slug
LEFT JOIN speech_jobs j ON j.book_slug = c.book_slug AND j.rendition = c.rendition
    AND j.lang = c.lang AND j.rel_path = c.rel_path AND j.profile = ''
WHERE b.audio_on = 1 AND c.file_type = 'markdown' AND c.speech_hash IS NOT NULL;

-- name: speech_sources  (?1 book)
SELECT c.rendition, c.lang, c.rel_path, c.audio_voice, c.audio_hash, c.marks_hash,
    a.size AS audio_size, j.status AS job_status, c.speech_hash IS NULL AS silent, m.mime AS marks_mime
FROM chapters c
LEFT JOIN assets a ON a.content_hash = c.audio_hash
LEFT JOIN assets m ON m.content_hash = c.marks_hash
LEFT JOIN speech_jobs j ON j.book_slug = c.book_slug AND j.rendition = c.rendition
    AND j.lang = c.lang AND j.rel_path = c.rel_path AND j.profile = ''
WHERE c.book_slug = ?1 AND c.file_type = 'markdown'
ORDER BY c.rendition, c.lang, c.rel_path;

-- name: speech_assets  (?1 book or null)
SELECT j.book_slug, j.rendition, j.lang, j.rel_path, j.profile, j.status, j.audio_hash,
    j.marks_hash, a.size AS audio_size, m.size AS marks_size
FROM speech_jobs j
LEFT JOIN assets a ON a.content_hash = j.audio_hash
LEFT JOIN assets m ON m.content_hash = j.marks_hash
WHERE j.profile <> '' AND (?1 IS NULL OR j.book_slug = ?1)
ORDER BY j.book_slug, j.rendition, j.lang, j.rel_path, j.profile;

-- ── Speech jobs ──────────────────────────────────────────────────────────────

-- One queue. The profile '' is the default voice of the chapter: its result goes
-- to the chapter, and the job is deleted. Any other profile names a recipe, and
-- its result stays in the row. Nothing is queued for a book that is off. Work that
-- nobody asked for proves again that the chapter has no such audio: it may have
-- been made since somebody looked.
-- name: job_enqueue  (?1 [[book, rendition, lang, path, profile, recipe, speech hash, priority, automatic]], ?2 now, ?3 policy revision, ?4 in a publish)
INSERT INTO speech_jobs (book_slug, rendition, lang, rel_path, profile, recipe,
                         speech_hash, priority, automatic, enqueued_at)
SELECT c.book_slug, c.rendition, c.lang, c.rel_path, j.value ->> 4, j.value ->> 5,
       c.speech_hash, j.value ->> 7, j.value ->> 8, ?2
FROM json_each(?1) j
JOIN chapters c ON c.book_slug = j.value ->> 0 AND c.rendition = j.value ->> 1
    AND c.lang = j.value ->> 2 AND c.rel_path = j.value ->> 3 AND c.speech_hash = j.value ->> 6
WHERE (SELECT policy_revision = ?3 AND (?4 = 0 OR batch_ok = 1) FROM server_state WHERE id = 1)
  AND (SELECT audio_on FROM books WHERE slug = c.book_slug) = 1
  AND (j.value ->> 8 = 0 OR c.audio_hash IS NULL OR c.audio_speech_hash IS NOT c.speech_hash
       OR c.audio_voice IS NOT j.value ->> 5)
ON CONFLICT (book_slug, rendition, lang, rel_path, profile) DO UPDATE SET
    status = CASE WHEN speech_jobs.speech_hash = excluded.speech_hash
                   AND speech_jobs.recipe = excluded.recipe
                   AND speech_jobs.status = 'running' THEN 'running' ELSE 'queued' END,
    lease_token = CASE WHEN speech_jobs.speech_hash = excluded.speech_hash
                        AND speech_jobs.recipe = excluded.recipe THEN speech_jobs.lease_token END,
    lease_until = CASE WHEN speech_jobs.speech_hash = excluded.speech_hash
                        AND speech_jobs.recipe = excluded.recipe THEN speech_jobs.lease_until END,
    recipe = excluded.recipe, speech_hash = excluded.speech_hash,
    priority = max(speech_jobs.priority, excluded.priority),
    automatic = min(speech_jobs.automatic, excluded.automatic), attempts = 0, error = NULL,
    enqueued_at = excluded.enqueued_at, finished_at = NULL, audio_hash = NULL, marks_hash = NULL
WHERE speech_jobs.speech_hash <> excluded.speech_hash OR speech_jobs.recipe <> excluded.recipe
   OR (speech_jobs.status = 'failed' AND excluded.priority >= 100)
   OR (speech_jobs.status IN ('queued', 'running') AND excluded.priority > speech_jobs.priority);

-- What a request for the default voice must know of the chapter.
-- name: audio_is_made  (?1..?4 key, ?5 speech hash, ?6 voice)
SELECT 1 FROM chapters
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
  AND audio_speech_hash = ?5 AND audio_voice = ?6
  AND audio_hash IS NOT NULL AND marks_hash IS NOT NULL;

-- The other waiting chapters of a book in which one was asked for.
-- name: job_promote_book  (?1 book, ?2 priority)
UPDATE speech_jobs SET priority = ?2
WHERE book_slug = ?1 AND status = 'queued' AND priority < ?2;

-- name: job_claim  (?1 new token, ?2 now, ?3 interactive only)
UPDATE speech_jobs SET status = 'running', attempts = attempts + 1,
    lease_token = ?1, lease_until = ?2 + 120000
WHERE (book_slug, rendition, lang, rel_path, profile) = (
    SELECT j.book_slug, j.rendition, j.lang, j.rel_path, j.profile
    FROM speech_jobs j JOIN chapters c USING (book_slug, rendition, lang, rel_path)
    WHERE j.status IN ('queued', 'running') AND (j.status = 'queued' OR j.lease_until < ?2)
      AND j.speech_hash = c.speech_hash AND (?3 = 0 OR j.priority >= 100)
      AND (SELECT audio_on FROM books WHERE slug = j.book_slug) = 1
      AND (j.priority >= 100 OR (SELECT speech_paused FROM server_state WHERE id = 1) = 0)
    ORDER BY j.priority DESC, j.attempts, j.enqueued_at, j.book_slug, j.rendition, j.lang,
        j.rel_path, j.profile LIMIT 1)
RETURNING book_slug, rendition, lang, rel_path, profile, recipe, speech_hash, automatic, attempts,
    lease_token;

-- name: job_renew  (?1..?5 key, ?6 token, ?7 now)
UPDATE speech_jobs SET lease_until = ?7 + 120000
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5
  AND lease_token = ?6 AND status = 'running'
  AND (SELECT audio_on FROM books WHERE slug = ?1) = 1;

-- The result of a job, in one batch behind `objects_fence`. The statements prove
-- the same: this claim still holds the job, the chapter has the same script, and
-- the settings are the ones that were read, and the audio of the book is on. The
-- job itself changes last. Audio that a request recorded meanwhile, of the same
-- script and voice, is not replaced: devices may have it already.
-- name: job_finish_chapter  (?1..?5 key, ?6 token, ?7 policy revision, ?8 audio, ?9 marks, ?10 voice)
UPDATE chapters SET audio_hash = ?8, marks_hash = ?9, audio_voice = ?10,
    audio_speech_hash = speech_hash
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
  AND (SELECT batch_ok AND policy_revision = ?7 FROM server_state WHERE id = 1)
  AND speech_hash = (SELECT j.speech_hash FROM speech_jobs j
      WHERE j.book_slug = ?1 AND j.rendition = ?2 AND j.lang = ?3 AND j.rel_path = ?4
        AND j.profile = ?5 AND j.lease_token = ?6 AND j.status = 'running')
  AND (audio_hash IS NULL OR marks_hash IS NULL OR audio_voice IS NOT ?10
       OR audio_speech_hash IS NOT speech_hash)
  AND (SELECT audio_on FROM books WHERE slug = ?1) = 1;

-- The epoch moves with the audio, because the manifest lists it.
-- name: job_finish_epoch  (?1..?5 key, ?6 token, ?7 policy revision)
UPDATE server_state SET content_epoch = content_epoch + 1
WHERE id = 1 AND batch_ok = 1 AND policy_revision = ?7
  AND EXISTS (SELECT 1 FROM speech_jobs j
      JOIN chapters c USING (book_slug, rendition, lang, rel_path)
      WHERE j.book_slug = ?1 AND j.rendition = ?2 AND j.lang = ?3 AND j.rel_path = ?4
        AND j.profile = ?5 AND j.lease_token = ?6 AND j.status = 'running'
        AND j.speech_hash = c.speech_hash)
  AND (SELECT audio_on FROM books WHERE slug = ?1) = 1;

-- name: job_finish_default  (?1..?5 key, ?6 token, ?7 policy revision)
DELETE FROM speech_jobs
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5
  AND lease_token = ?6 AND status = 'running'
  AND (SELECT batch_ok AND policy_revision = ?7 FROM server_state WHERE id = 1)
  AND speech_hash = (SELECT c.speech_hash FROM chapters c
      WHERE c.book_slug = ?1 AND c.rendition = ?2 AND c.lang = ?3 AND c.rel_path = ?4)
  AND (SELECT audio_on FROM books WHERE slug = ?1) = 1;

-- name: job_finish_variant  (?1..?5 key, ?6 token, ?7 policy revision, ?8 audio, ?9 marks, ?10 now)
UPDATE speech_jobs SET status = 'ready', audio_hash = ?8, marks_hash = ?9, error = NULL,
    lease_token = NULL, lease_until = NULL, finished_at = ?10
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5
  AND lease_token = ?6 AND status = 'running'
  AND (SELECT batch_ok AND policy_revision = ?7 FROM server_state WHERE id = 1)
  AND speech_hash = (SELECT c.speech_hash FROM chapters c
      WHERE c.book_slug = ?1 AND c.rendition = ?2 AND c.lang = ?3 AND c.rel_path = ?4)
  AND (SELECT audio_on FROM books WHERE slug = ?1) = 1;

-- Work made for settings that changed meanwhile was no failed attempt.
-- name: job_release  (?1..?5 key, ?6 token)
UPDATE speech_jobs SET status = 'queued', attempts = attempts - 1,
    lease_token = NULL, lease_until = NULL
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5
  AND lease_token = ?6 AND status = 'running';

-- name: job_fail  (?1..?5 key, ?6 token, ?7 error, ?8 max attempts, ?9 now)
UPDATE speech_jobs SET status = CASE WHEN attempts >= ?8 THEN 'failed' ELSE 'queued' END,
    error = ?7, finished_at = ?9, lease_token = NULL, lease_until = NULL
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ?5
  AND lease_token = ?6 AND status = 'running';

-- name: job_revive  (?1 max attempts, ?2 finished before, ?3 enqueued after)
UPDATE speech_jobs SET status = 'queued', attempts = ?1 - 1
WHERE status = 'failed' AND profile = '' AND automatic = 1 AND finished_at <= ?2 AND enqueued_at >= ?3;

-- name: job_retry  (?1 book or null)
UPDATE speech_jobs SET status = 'queued', attempts = 0, error = NULL
WHERE status = 'failed' AND (?1 IS NULL OR book_slug = ?1);

-- Audio that a request made itself, for a chapter without any. It never replaces a
-- recording, and is not recorded once the audio of the book is off.
-- name: audio_bake_epoch  (?1..?4 key, ?5 speech hash, ?6 voice, ?7 policy revision)
UPDATE server_state SET content_epoch = content_epoch + 1
WHERE id = 1 AND batch_ok = 1 AND policy_revision = ?7
  AND EXISTS (SELECT 1 FROM chapters
      WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
        AND speech_hash = ?5 AND audio_hash IS NULL)
  AND (SELECT audio_on FROM books WHERE slug = ?1) = 1;

-- name: audio_bake  (?1..?4 key, ?5 speech hash, ?6 voice, ?7 policy revision, ?8 audio, ?9 marks)
UPDATE chapters SET audio_hash = ?8, marks_hash = ?9, audio_voice = ?6, audio_speech_hash = ?5
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND speech_hash = ?5
  AND audio_hash IS NULL
  AND (SELECT audio_on FROM books WHERE slug = ?1) = 1
  AND (SELECT batch_ok AND policy_revision = ?7 FROM server_state WHERE id = 1);

-- The waiting job for this voice has nothing left to do.
-- name: audio_bake_job  (?1..?4 key, ?5 speech hash, ?6 voice, ?7 policy revision)
DELETE FROM speech_jobs
WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4 AND profile = ''
  AND recipe = ?6 AND (SELECT batch_ok AND policy_revision = ?7 FROM server_state WHERE id = 1)
  AND EXISTS (SELECT 1 FROM chapters
      WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4
        AND audio_speech_hash = ?5 AND audio_voice = ?6);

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
    UNION ALL SELECT resources FROM chapters WHERE body_version = 2
    UNION ALL SELECT json_array(cover_hash, backdrop_hash, card_backdrop_hash, pack_hash)
        FROM books
    UNION ALL SELECT json_array(audio_hash, marks_hash) FROM speech_jobs) AS named,
    json_each(named.hashes) AS item
WHERE item.value IS NOT NULL AND item.value NOT IN (SELECT content_hash FROM assets)
ORDER BY hash;

-- name: book_pack  (?1 book)
SELECT pack_hash FROM books WHERE slug = ?1;

-- name: book_packs
SELECT slug, pack_hash FROM books
WHERE pack_hash IN (SELECT content_hash FROM assets WHERE condemned_at IS NULL);

-- name: default_langs
SELECT book_slug, kind, default_lang FROM renditions;

-- name: import_packs  (?1 [[book, pack hash]])
UPDATE books SET pack_hash = j.value ->> 1 FROM json_each(?1) j WHERE slug = j.value ->> 0;

-- name: import_scripts  (?1 [[book, rendition, lang, path, speech hash]])
UPDATE chapters SET speech_hash = j.value ->> 4,
    audio_speech_hash = CASE WHEN audio_hash IS NOT NULL THEN j.value ->> 4 END
FROM json_each(?1) j
WHERE book_slug = j.value ->> 0 AND rendition = j.value ->> 1 AND lang = j.value ->> 2
  AND rel_path = j.value ->> 3;

-- name: import_voices  (?1 [[book, rendition, lang, path, profile, recipe, speech hash, audio, marks]])
INSERT INTO speech_jobs (book_slug, rendition, lang, rel_path, profile, recipe, speech_hash,
                         status, priority, attempts, enqueued_at, audio_hash, marks_hash)
SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, value ->> 6,
    'ready', 0, 1, 0, value ->> 7, value ->> 8
FROM json_each(?1);

-- name: import_audio  (?1 [book])
UPDATE books SET audio_on = slug IN (SELECT value FROM json_each(?1));

-- name: import_speech
SELECT book_slug, rendition, lang, rel_path, speech_hash, audio_speech_hash FROM chapters;

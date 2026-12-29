-- Read a PostgreSQL store of an earlier version for `liveview import-store`.
--
--   psql "$DATABASE_URL" -X -v dir=/path/to/export -f export.sql
--
-- `dir` must exist and be empty. The script only reads, in one transaction, so
-- all files describe the same moment. Stop the server and its synchronization
-- first: what they write later is not in the export. Each file has one JSON
-- object on each line, with the columns that the new store has.

\set ON_ERROR_STOP on
\cd :dir
\set lines 'WITH (FORMAT csv, QUOTE E''\\x01'', DELIMITER E''\\x02'')'
SET client_encoding = 'UTF8';
BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY;

-- The hash of a book's node in the deployed tree decides whether the next sync
-- moves the book's date, so it comes along.
COPY (SELECT row_to_json(t) FROM (
    SELECT slug, label, description, tags, collection, author, cover_hash, backdrop_hash,
        card_backdrop_hash, default_rendition,
        (SELECT child ->> 1 FROM deploy_root d JOIN merkle_nodes m ON m.node_hash = d.root_hash,
             jsonb_array_elements(m.payload::jsonb) child
         WHERE child ->> 0 = slug) AS subtree_hash,
        created_at, updated_at
    FROM books) t) TO STDOUT :lines \g books.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT book_slug, kind, label, default_lang, voice, manifest, ord FROM renditions) t)
TO STDOUT :lines \g renditions.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT book_slug, rendition, lang, label, ord FROM editions) t)
TO STDOUT :lines \g editions.jsonl

-- The digests are made here, so the import checks what this database has.
COPY (SELECT row_to_json(t) FROM (
    SELECT book_slug, rendition, lang, rel_path, file_type, content_hash, render_version,
        html, markdown, asset_hash, audio_hash, marks_hash, audio_voice,
        encode(sha256(convert_to(html, 'UTF8')), 'hex') AS html_sha256,
        encode(sha256(convert_to(markdown, 'UTF8')), 'hex') AS markdown_sha256
    FROM chapters) t) TO STDOUT :lines \g chapters.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT content_hash, mime, size, touched_at FROM assets) t)
TO STDOUT :lines \g assets.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT '' AS book_slug, '' AS rendition, config FROM speech_defaults
    UNION ALL SELECT book_slug, '', config FROM book_speech_configs
    UNION ALL SELECT book_slug, rendition, config FROM speech_configs) t)
TO STDOUT :lines \g speech_policy.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT book_slug, rendition, lang, rel_path, content_hash, leaf_kind, voice, status, priority,
        attempts, error, enqueued_at, started_at, finished_at, automatic
    FROM audio_tasks) t) TO STDOUT :lines \g audio_tasks.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT book_slug, rendition, lang, rel_path, profile, recipe, content_hash, status, priority,
        attempts, floor(extract(epoch FROM lease_until) * 1000)::bigint AS lease_until, error,
        audio_hash, marks_hash
    FROM speech_audio) t) TO STDOUT :lines \g speech_audio.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT book_slug, rendition, lang, rel_path, content_hash, profile, ready
    FROM speech_preparation) t) TO STDOUT :lines \g speech_preparation.jsonl

COPY (SELECT row_to_json(t) FROM (SELECT key, kind, lang, text FROM narration) t)
TO STDOUT :lines \g narration.jsonl

-- As text, because not every reader of JSON keeps all digits of a number.
COPY (SELECT row_to_json(t) FROM (
    SELECT path, scroll::text AS scroll, updated_at FROM progress) t)
TO STDOUT :lines \g progress.jsonl

COPY (SELECT row_to_json(t) FROM (SELECT key, value, updated_at FROM settings) t)
TO STDOUT :lines \g settings.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT id, (snapshot ->> 'revision')::bigint AS revision, snapshot::text AS snapshot
    FROM library_state) t) TO STDOUT :lines \g library_state.jsonl

COPY (SELECT row_to_json(t) FROM (
    SELECT revision, snapshot::text AS snapshot,
        floor(extract(epoch FROM created_at) * 1000)::bigint AS created_at
    FROM library_history) t) TO STDOUT :lines \g library_history.jsonl

-- The one row of the server's state, and how many rows each file must have.
COPY (SELECT json_build_object(
    'format', 1,
    'state', json_build_object(
        'root_hash', (SELECT root_hash FROM deploy_root),
        'content_epoch', coalesce((SELECT content_epoch FROM deploy_root), 0),
        'deployed_at', coalesce((SELECT updated_at FROM deploy_root), 0),
        'speech_paused', coalesce((SELECT paused FROM speech_preparation_control), false),
        'tree_text', (SELECT json FROM site_tree WHERE rendition = 'text'),
        'tree_audio', (SELECT json FROM site_tree WHERE rendition = 'audio')),
    'rows', json_build_object(
        'books', (SELECT count(*) FROM books),
        'renditions', (SELECT count(*) FROM renditions),
        'editions', (SELECT count(*) FROM editions),
        'chapters', (SELECT count(*) FROM chapters),
        'assets', (SELECT count(*) FROM assets),
        'speech_policy', (SELECT count(*) FROM speech_defaults)
            + (SELECT count(*) FROM book_speech_configs) + (SELECT count(*) FROM speech_configs),
        'audio_tasks', (SELECT count(*) FROM audio_tasks),
        'speech_audio', (SELECT count(*) FROM speech_audio),
        'speech_preparation', (SELECT count(*) FROM speech_preparation),
        'narration', (SELECT count(*) FROM narration),
        'progress', (SELECT count(*) FROM progress),
        'settings', (SELECT count(*) FROM settings),
        'library_state', (SELECT count(*) FROM library_state),
        'library_history', (SELECT count(*) FROM library_history))))
TO STDOUT :lines \g export.json

COMMIT;

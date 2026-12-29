-- Bring reading progress, settings and the library organization back into the
-- PostgreSQL store of an earlier version. The content there is as it was.
--
--   liveview export-reader reader.json
--   psql "$DATABASE_URL" -X -f restore-reader.sql < reader.json
--
-- The newer value wins, and of two with the same time the one from the file, as
-- in both servers. So the script can run again and keeps what the earlier version
-- wrote after it was started again.

\set ON_ERROR_STOP on
SET client_encoding = 'UTF8';
BEGIN;
CREATE TEMPORARY TABLE reader (doc JSONB NOT NULL) ON COMMIT DROP;
\copy reader FROM pstdin WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')

-- Fail on an empty or another file instead of restoring nothing.
DO $$
BEGIN
    IF (SELECT count(*) FROM reader WHERE doc ->> 'format' = '1') <> 1 THEN
        RAISE EXCEPTION 'standard input is no output of liveview export-reader';
    END IF;
END $$;

INSERT INTO progress (path, scroll, updated_at)
SELECT p ->> 'path', (p ->> 'scroll')::double precision, (p ->> 'updated_at')::bigint
FROM reader, jsonb_array_elements(doc -> 'progress') p
ON CONFLICT (path) DO UPDATE SET scroll = EXCLUDED.scroll, updated_at = EXCLUDED.updated_at
WHERE progress.updated_at <= EXCLUDED.updated_at;

INSERT INTO settings (key, value, updated_at)
SELECT s ->> 'key', s ->> 'value', (s ->> 'updated_at')::bigint
FROM reader, jsonb_array_elements(doc -> 'settings') s
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
WHERE settings.updated_at <= EXCLUDED.updated_at;

INSERT INTO library_history (revision, snapshot, created_at)
SELECT (h ->> 'revision')::bigint, h -> 'snapshot',
    to_timestamp((h ->> 'created_at')::bigint / 1000.0)
FROM reader, jsonb_array_elements(doc -> 'library_history') h
ON CONFLICT (revision) DO NOTHING;

INSERT INTO library_state (id, snapshot)
SELECT 1, doc -> 'library' FROM reader WHERE jsonb_typeof(doc -> 'library') = 'object'
ON CONFLICT (id) DO UPDATE SET snapshot = EXCLUDED.snapshot
WHERE (library_state.snapshot ->> 'revision')::bigint
    < (EXCLUDED.snapshot ->> 'revision')::bigint;

COMMIT;

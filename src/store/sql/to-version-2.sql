-- The last part of the way from schema version 1 to 2, after the program has
-- written the scripts and the switches: one queue instead of three tables.
--
-- A finished voice stays while its chapter still says what it was made from.
INSERT INTO speech_jobs (book_slug, rendition, lang, rel_path, profile, recipe, speech_hash,
                         status, priority, attempts, enqueued_at, audio_hash, marks_hash)
SELECT s.book_slug, s.rendition, s.lang, s.rel_path, s.profile, s.recipe, c.speech_hash,
    'ready', s.priority, s.attempts, 0, s.audio_hash, s.marks_hash
FROM speech_audio s JOIN chapters c USING (book_slug, rendition, lang, rel_path)
WHERE s.status = 'ready' AND s.content_hash = c.content_hash AND c.speech_hash IS NOT NULL;

ALTER TABLE books ADD COLUMN audio_set_at INTEGER NOT NULL DEFAULT 0;

-- The lists of voices name the switch now.
UPDATE server_state SET content_epoch = content_epoch + 1 WHERE id = 1;

DROP TABLE audio_tasks;
DROP TABLE speech_audio;
DROP TABLE speech_preparation;
DROP TABLE narration;

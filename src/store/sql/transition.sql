-- Tables of the narration queue as the reader API reports it today. They stay
-- until jobs belong to a narration script (`speech_jobs`), and then go.
--
-- `/api/tasks` and `/api/manifest` report finished default jobs, and
-- `/api/speech` and `/api/speech-preparation` the state of each variant. A
-- finished row in `speech_jobs` would be deleted, so moving the queue there
-- changes those answers and belongs with that change.

-- The default narration of a chapter, one row for each chapter that needs it.
CREATE TABLE audio_tasks (
    book_slug    TEXT NOT NULL,
    rendition    TEXT NOT NULL,
    lang         TEXT NOT NULL,
    rel_path     TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    leaf_kind    TEXT NOT NULL,
    voice        TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'done', 'failed')),
    priority     INTEGER NOT NULL DEFAULT 0,
    attempts     INTEGER NOT NULL DEFAULT 0,
    error        TEXT,
    enqueued_at  INTEGER NOT NULL,
    started_at   INTEGER,
    finished_at  INTEGER,
    automatic    INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1)),
    PRIMARY KEY (book_slug, rendition, lang, rel_path),
    FOREIGN KEY (book_slug, rendition, lang, rel_path)
        REFERENCES chapters (book_slug, rendition, lang, rel_path) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX audio_tasks_claim ON audio_tasks (priority DESC, enqueued_at)
    WHERE status = 'queued';

-- One voice and encoding of a chapter, named by its recipe.
CREATE TABLE speech_audio (
    book_slug    TEXT NOT NULL,
    rendition    TEXT NOT NULL,
    lang         TEXT NOT NULL,
    rel_path     TEXT NOT NULL,
    profile      TEXT NOT NULL,
    recipe       TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'ready', 'failed')),
    priority     INTEGER NOT NULL DEFAULT 100,
    attempts     INTEGER NOT NULL DEFAULT 0,
    lease_until  INTEGER,
    error        TEXT,
    audio_hash   TEXT,
    marks_hash   TEXT,
    PRIMARY KEY (book_slug, rendition, lang, rel_path, profile),
    FOREIGN KEY (book_slug, rendition, lang, rel_path)
        REFERENCES chapters (book_slug, rendition, lang, rel_path) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX speech_audio_claim ON speech_audio (status, lease_until)
    WHERE status IN ('queued', 'running');

-- The automatic narration that a chapter was last prepared for.
CREATE TABLE speech_preparation (
    book_slug    TEXT NOT NULL,
    rendition    TEXT NOT NULL,
    lang         TEXT NOT NULL,
    rel_path     TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    profile      TEXT NOT NULL,
    ready        INTEGER NOT NULL CHECK (ready IN (0, 1)),
    PRIMARY KEY (book_slug, rendition, lang, rel_path),
    FOREIGN KEY (book_slug, rendition, lang, rel_path)
        REFERENCES chapters (book_slug, rendition, lang, rel_path) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

-- The spoken text of a diagram, table, formula or code block, named by content.
CREATE TABLE narration (
    key  TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    lang TEXT NOT NULL,
    text TEXT NOT NULL
) STRICT, WITHOUT ROWID;

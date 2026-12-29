-- LiveView store: the tables of a self-hosted server (SQLite) and of
-- Cloudflare D1. Only features that both have may be used here.
--
-- A book has renditions (text, audio), a rendition has editions (one for each
-- language), and a chapter is the leaf, named by (book, rendition, lang,
-- rel_path). Bodies, sidebar trees, artwork, audio and marks are objects named
-- by their hash; `assets` lists every one of them.
--
-- `usage_day`, `books.kind`, the publication columns of `editions` and the block
-- and device columns of `progress` are defined for later steps and hold only
-- their defaults now.

-- One row. `batch_ok` is 1 only inside a publish batch: the fence sets it, every
-- statement that writes content needs it, and the last statement clears it.
CREATE TABLE server_state (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    root_hash       TEXT,
    content_epoch   INTEGER NOT NULL DEFAULT 0,
    deployed_at     INTEGER NOT NULL DEFAULT 0,
    tree_text_hash  TEXT,
    tree_audio_hash TEXT,
    policy_revision INTEGER NOT NULL DEFAULT 0,
    speech_paused   INTEGER NOT NULL DEFAULT 0 CHECK (speech_paused IN (0, 1)),
    publish_token   TEXT,
    publish_until   INTEGER NOT NULL DEFAULT 0,
    batch_ok        INTEGER NOT NULL DEFAULT 0 CHECK (batch_ok IN (0, 1)),
    mode            TEXT NOT NULL DEFAULT 'normal' CHECK (mode IN ('normal', 'saver')),
    lifted_day      INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO server_state (id) VALUES (1);

-- `subtree_hash` is the book's node in the deployed Merkle tree; a publish that
-- changes it moves `updated_at`. `pack_hash` names one file with all texts of the
-- book. The server makes audio only while `audio_on` is 1; a publish never changes
-- it for a book that exists. `audio_set_at` is when a reader last chose it, so that
-- an older choice that arrives late loses. Times are unix milliseconds.
CREATE TABLE books (
    slug               TEXT PRIMARY KEY,
    label              TEXT NOT NULL,
    description        TEXT,
    tags               TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
    collection         TEXT,
    author             TEXT,
    cover_hash         TEXT,
    backdrop_hash      TEXT,
    card_backdrop_hash TEXT,
    default_rendition  TEXT NOT NULL,
    kind               TEXT NOT NULL DEFAULT 'book' CHECK (kind IN ('article', 'book')),
    subtree_hash       TEXT NOT NULL DEFAULT '',
    pack_hash          TEXT,
    audio_on           INTEGER NOT NULL DEFAULT 1 CHECK (audio_on IN (0, 1)),
    created_at         INTEGER NOT NULL DEFAULT 0,
    updated_at         INTEGER NOT NULL DEFAULT 0,
    audio_set_at       INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;

CREATE TABLE renditions (
    book_slug    TEXT NOT NULL REFERENCES books (slug) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    label        TEXT NOT NULL,
    default_lang TEXT NOT NULL,
    voice        TEXT,
    manifest     INTEGER NOT NULL CHECK (manifest IN (0, 1)),
    ord          INTEGER NOT NULL,
    PRIMARY KEY (book_slug, kind)
) STRICT, WITHOUT ROWID;

CREATE TABLE editions (
    book_slug TEXT NOT NULL,
    rendition TEXT NOT NULL,
    lang      TEXT NOT NULL,
    label     TEXT NOT NULL,
    ord       INTEGER NOT NULL,
    for_blog         INTEGER NOT NULL DEFAULT 0 CHECK (for_blog IN (0, 1)),
    source_digest    TEXT,
    published_digest TEXT,
    withdrawn        INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
    state            TEXT GENERATED ALWAYS AS (CASE
        WHEN for_blog = 0 THEN NULL
        WHEN withdrawn = 1 THEN 'withdrawn'
        WHEN published_digest IS NULL THEN 'draft'
        WHEN published_digest IS source_digest THEN 'published'
        ELSE 'changed' END) VIRTUAL,
    PRIMARY KEY (book_slug, rendition, lang),
    FOREIGN KEY (book_slug, rendition) REFERENCES renditions (book_slug, kind) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;

-- `body_hash` names a gzip JSON object with the rendered HTML and the source.
-- `html_bytes` is the UTF-8 size of the HTML. An image or PDF has `asset_hash`.
-- `speech_hash` names the script in `scripts/`: what a voice says for the
-- chapter, null when that is nothing. `audio_speech_hash` is the script that the
-- audio was made from.
CREATE TABLE chapters (
    book_slug      TEXT NOT NULL REFERENCES books (slug) ON DELETE CASCADE,
    rendition      TEXT NOT NULL,
    lang           TEXT NOT NULL,
    rel_path       TEXT NOT NULL,
    file_type      TEXT NOT NULL,
    content_hash   TEXT NOT NULL,
    render_version INTEGER NOT NULL DEFAULT 1,
    body_hash      TEXT,
    body_version   INTEGER NOT NULL DEFAULT 1 CHECK (body_version IN (1, 2)),
    resources      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(resources)),
    html_bytes     INTEGER,
    asset_hash     TEXT,
    audio_hash     TEXT,
    marks_hash     TEXT,
    audio_voice    TEXT,
    speech_hash    TEXT,
    audio_speech_hash TEXT,
    PRIMARY KEY (book_slug, rendition, lang, rel_path)
) STRICT, WITHOUT ROWID;

-- Every registered object. `touched_at` defers the collection of an object that
-- nothing refers to yet; a condemned one is being deleted and cannot be used.
CREATE TABLE assets (
    content_hash TEXT PRIMARY KEY,
    mime         TEXT NOT NULL,
    size         INTEGER NOT NULL,
    touched_at   INTEGER NOT NULL DEFAULT 0,
    condemned_at INTEGER
) STRICT, WITHOUT ROWID;

-- Narration settings at three scopes: ('', '') for the library, (book, '') and
-- (book, rendition).
CREATE TABLE speech_policy (
    book_slug TEXT NOT NULL,
    rendition TEXT NOT NULL,
    config    TEXT NOT NULL CHECK (json_valid(config)),
    PRIMARY KEY (book_slug, rendition),
    CHECK (book_slug <> '' OR rendition = '')
) STRICT, WITHOUT ROWID;
INSERT INTO speech_policy VALUES ('', '', '{}');

-- Audio to be made. The profile '' is the default voice of the chapter; that job is
-- deleted when it is done, because the chapter then has the result. Another
-- profile is a recipe of its own and keeps its result here.
CREATE TABLE speech_jobs (
    book_slug    TEXT NOT NULL,
    rendition    TEXT NOT NULL,
    lang         TEXT NOT NULL,
    rel_path     TEXT NOT NULL,
    profile      TEXT NOT NULL,
    recipe       TEXT NOT NULL,
    speech_hash  TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'running', 'ready', 'failed')),
    priority     INTEGER NOT NULL DEFAULT 0,
    automatic    INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1)),
    attempts     INTEGER NOT NULL DEFAULT 0,
    lease_token  TEXT,
    lease_until  INTEGER,
    error        TEXT,
    enqueued_at  INTEGER NOT NULL,
    finished_at  INTEGER,
    audio_hash   TEXT,
    marks_hash   TEXT,
    PRIMARY KEY (book_slug, rendition, lang, rel_path, profile),
    FOREIGN KEY (book_slug, rendition, lang, rel_path)
        REFERENCES chapters (book_slug, rendition, lang, rel_path) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX speech_jobs_claim ON speech_jobs (priority DESC, attempts, enqueued_at)
    WHERE status IN ('queued', 'running');

CREATE TABLE progress (
    path        TEXT PRIMARY KEY,
    scroll      REAL NOT NULL,
    block       TEXT,              -- block at the top of the screen; null from old apps
    block_share REAL,              -- how far into that block
    updated_at  INTEGER NOT NULL,
    device      TEXT NOT NULL DEFAULT '',
    prev_scroll REAL,              -- the position that another device replaced
    prev_block  TEXT,
    prev_block_share REAL,
    prev_at     INTEGER
) STRICT, WITHOUT ROWID;

CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE usage_day (
    day          INTEGER PRIMARY KEY,
    requests     INTEGER NOT NULL,
    rows_read    INTEGER NOT NULL,
    rows_written INTEGER NOT NULL,
    r2_reads     INTEGER NOT NULL,
    r2_writes    INTEGER NOT NULL
) STRICT;

CREATE TABLE library_state (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL,
    snapshot TEXT NOT NULL CHECK (json_valid(snapshot))
) STRICT;

CREATE TABLE library_history (
    revision   INTEGER PRIMARY KEY,
    snapshot   TEXT NOT NULL CHECK (json_valid(snapshot)),
    created_at INTEGER NOT NULL
) STRICT;

---
type: guide
description: Moving an existing PostgreSQL and S3 store into the SQLite store, backing it up, and going back.
---

# Moving a store from PostgreSQL

Earlier versions kept the library in PostgreSQL and an S3-compatible store. This
version keeps it in one directory (see
[ADR 0014](../specs/decisions/adr-0014-sqlite-and-plain-files.md)). A new
installation needs nothing from this page: `liveview sync` creates the store.

The move reads the old store and writes a new directory. The old store stays as
it is, so going back is possible until you delete it.

## What you need

- `psql`, and read access to the database of the earlier version
- a tool that copies all objects of the bucket into a directory, for example
  `rclone copy`
- free space for the export, the copied objects and the new store at once
- `src/store/sql/postgres/export.sql` of this version

## Move

1. Stop the sync. Wait until no narration is running, then save what the server
   answers:

   ```bash
   mkdir -p /srv/export/objects
   curl -fsS "$OLD_SERVER/api/dag" > /srv/export/dag.json
   ```

2. Stop the server of the earlier version. From here on readers keep their
   progress on the device and send it later.
3. Export the rows and the objects:

   ```bash
   psql "$DATABASE_URL" -X -v dir=/srv/export -f export.sql
   rclone copy remote:liveview /srv/export/objects
   ```

4. Import:

   ```bash
   liveview import-store /srv/export --store /srv/liveview --dag /srv/export/dag.json \
     --audio first-book,second-book
   ```

   `--audio` names the books for which the server goes on making audio. It is off
   for all others, and without the option for every book. A book that is off keeps
   and plays all the audio it has, and a reader can switch each book later.

   It copies everything, and then compares every row, every text and every
   object with the export, and its own `/api/dag` with the saved one. Only the
   addresses of the lists of voices and contents may differ, because they tell of
   the audio switch, and those of transcripts that borrow the script of another
   language, because they name it now. It prints which kinds of resources differ and exits with an
   error if there is any other difference. The store has no `liveview.db` until
   all of it is right. Run the command again after the cause is removed; a store
   that is complete is never overwritten.

5. Give the new server and its sync the [settings of the old
   ones](#settings-that-change-an-answer).
6. Start this version with `LIVEVIEW_STORE_DIR=/srv/liveview`, for the server,
   the sync and the other commands. `/api/root` answers the same root as before
   with an epoch that is one higher. Devices fetch the manifest and those lists
   again, and nothing else.
7. Run `liveview sync`. It reports `0 put` if the corpus did not change since the
   last sync of the earlier version, and publishes what did change.

### When the earlier version has to sync first

Usually it does not, and a sync is no harmless preparation: it also publishes
whatever changed in the corpus since the last one. It is needed when

- the import says that a row belongs to a book or chapter that is not there. A
  sync that was interrupted can leave such rows, and the next one removes them;
- the last sync of the earlier version failed or was interrupted.

Run it with the earlier version, and begin again with step 1: the saved
`/api/dag` and the export have to describe the library after that sync.

### Settings that change an answer

The import needs none of these variables. The server and the sync do, with the
values they had, or readers see other voices than before:

| Variable | Read by | What it changes |
|---|---|---|
| `LIVEVIEW_TTS_VOICE` | server, sync | The voice of books that name none, in the lists of voices and contents. With `LIVEVIEW_PREGEN_TEXT_AUDIO` also the root |
| `LIVEVIEW_KOKORO_TTS_CMD` | server | The offline voices in the lists of voices. It counts as soon as it is set, even to nothing |
| `LIVEVIEW_EDGE_TTS_CMD` | server | Without it and without the Kokoro command, the lists of voices say that no audio can be made |
| `LIVEVIEW_PREGEN_TEXT_AUDIO` | sync | The root: the same library gets another one |
| `LIVEVIEW_BOOK_END_PHRASES` | server | The spoken end of a book, which is in no list |

The lists of voices and contents are part of `/api/dag`, so with another setting
devices fetch them again.

### When an object is missing

If step 4 names an object that is missing, the earlier store has lost it
already. For audio, remove its row from `assets` in the old database; the next
sync of the earlier version then forgets the recording and makes it again.

## Go back

What a sync writes comes from the corpus, so only the reader's own state has to
travel: progress, settings and the library organization with its history.

```bash
# Stop this version first.
liveview export-reader reader.json --store /srv/liveview
psql "$DATABASE_URL" -X -f restore-reader.sql < reader.json
# Start the earlier version, and run its sync.
```

`restore-reader.sql` is next to `export.sql`. For progress and settings the newer
value wins, and the organization is replaced only by a later revision. It can run
more than once. What does not go back: narration settings and audio switches that
were changed on the server in the meantime, and audio made in the meantime. The
earlier version makes that audio again, and makes audio for every book as it did
before.

## Back up

While no sync runs:

```bash
sqlite3 /srv/liveview/liveview.db "VACUUM INTO '/srv/backup/liveview.db'"
rclone copy /srv/liveview/objects /srv/backup/objects --exclude '.unfinished/**'
rclone copy /srv/liveview/scripts /srv/backup/scripts --exclude '.unfinished/**'
```

The database comes first: an object is written before the row that names it, and
only a sync deletes one. Do not copy `liveview.db` itself while the server runs.
A name in `objects/` is the BLAKE3 hash of the file, except for the type
`application/vnd.liveview.body+gzip` in `assets`: there it is the hash of the
content before compression. A name with a suffix is derived from the object
before the first dot.

## Chapter bodies

By default `liveview sync` publishes version 1. Repeat `--body-v2 SLUG` for
each book that should also have version 2. Each run declares the full set.
Use the same corpus and other sync flags as before. A renderer diagnostic of
level error or an unreadable or missing image leaves that book at its previous
publication. A new book with an error stays absent. The other books publish
together. Sync exits unsuccessfully and lists the skipped books and errors.
Ordinary sync failures such as a store write error still abort the batch.
Unreferenced objects are eligible for normal collection.

The table layout and SQLite user version stay the same. In a selected text
Markdown row, `body_hash` still names version 1. The existing `body_version`
is 2 and `resources` maps logical names to registered hashes. Its `body` entry
names version 2 and `blocks` names its full block list. Other keys name
`client.js`, `style.css`, optional `math.css`
and `image:<decoded relative path>`. Fonts are inside the CSS. The body hash
is appended to the existing Merkle leaf kind, preserving version and voice.
The script hash, version 1 pack, spoken text,
units and audio addresses keep their existing rules.

A reader opts in with `?body=2` on `/api/root`, `/api/dag`, `/api/sizes`,
`/api/manifest/<slug>` and `/api/file`. Use the returned opaque root and ETag
for that capability only. On books without a second representation the
reader still gets the old answer. A version 2 DAG text entry has `v: 2`, a
hash, compressed byte count, immutable URL and a `resources` array. The
per-book manifest carries the same data in `document`. Each dependency has
a name, hash, byte count, MIME type and URL. Follow the supplied URLs,
including the body capability on the immutable URL. Fetch shared files once
per hash. Existing packs carry version 1, so a pack hit cannot satisfy a
version 2 address.

The uncompressed reader JSON contains `v`, `contract`, `title`, `outline`, `html`,
`resources` and `blocksHash`. Use the HTML's `data-block` elements in reading
order. Match image paths to the resource names above for their dimensions
and hashes. Unknown dimensions are null. Verify the uncompressed body before
storing it. Keep the old chapter available until every required dependency
of the new one is stored.

The capable DAG also includes `legacy` with the hash, byte count and URL
of the version 1 file response. The replica stores this at the ordinary text
path, the rendered body at the path with `#document` appended, and shared
dependencies once by hash. A reader rollback still finds version 1.

The DAG entry and manifest document also give a separate `blocks` descriptor
with `hash`, `bytes` and `url`. Its hash matches `blocksHash`. Fetch it on demand
for the renderer's exact block index (contract, language and records including
canonical text). It is excluded from required resources and offline sizes.
The publisher retains it for narration and backups. Current speech keys and
generation still use version 1. Both JSON objects use the same version 2
gzip type and BLAKE3 of their uncompressed bytes.

For a self-contained file, compare the response to the single line from
`liveview render --body-v2 --lang en chapter.md` including the line terminator.
This inspection command resolves images only beneath the chapter directory.

### Export and restore

The database snapshot and both directories in the backup procedure include
both representations. Export the snapshot's file list with
`sqlite3 -readonly snapshot.db < src/store/sql/export-references.sql`.
Every row names a folder, hash and MIME type or script. A `MISSING` registration
or absent file fails verification. For both `application/vnd.liveview.body+gzip`
and `application/vnd.liveview.body+gzip; version=2`, hash the decompressed
bytes. Copy the matching database and objects together on restore.

### Rollback

Run the new sync with the same inputs and remove the flag for each book
being rolled back. To revert the binary, omit all such flags, confirm
`SELECT count(*) FROM chapters WHERE body_version = 2` returns zero, then
install the preceding SQLite release. No schema migration or audio rebuild
is required. The next collection after the grace period removes the extra
objects. A restore to PostgreSQL still follows the earlier migration procedure.

## Comparing a second server

Add a `[server.remote]` section to the existing corpus configuration with
`address` set to the Worker HTTPS origin and `credential_file` set to an
absolute path. The file holds only the full service bearer, without the
Bearer prefix. Give it mode 0600. HTTP is accepted only on loopback for
local workerd. See the [machine contract](../worker/README.md).

Run the home server with this configuration and the same store directory as
`sync`. The deployment in SQLite is the durable signal. The server reconciles
on startup and after a deployment. The CLI returns as soon as local work
finishes. When the server is stopped, the latest deployment waits for startup.
Removing the section stops replication on the next start.

- `liveview remote status --store DIRECTORY` reads the last background result
  including the attempted root, error and retry time. Retry starts at 30
  seconds and doubles up to 15 minutes. A longer Retry-After takes precedence.
- `liveview --config FILE remote publish --store DIRECTORY` runs a foreground
  reconciliation. A concurrent publisher can get a lease conflict. Run again
  after the other publisher finishes or the two-minute lease expires.
- A configured speech adapter enables one remote queue consumer in the
  server. It uses the Worker’s switches, claims and UTC allowance. Keep
  `scripts/`, `objects/` and `remote-objects/` in the home object backup.
  The last directory preserves filtered packs and recordings independently
  of local content cleanup. Restore its shards alongside the ordinary object
  shards. Keep each server's reading state separate throughout comparison.
- Schedule `liveview --config FILE remote backup NEW_FILE` nightly with a fresh
  destination. The command copies shared tables, skips generated columns and
  checks two ordered reads around a single read of the changing usage counters.
  A detected change aborts the copy. Retry during a quiet period. The paged
  API offers no database snapshot token. Use `liveview remote verify FILE`
  offline to check schema version, tables, state, integrity and foreign keys.
  This file contains private reader data. It excludes sign-in data and blobs.
- Run `liveview --config FILE remote compare --home ORIGIN --session-file PATH CHECKPOINT`
  repeatedly with the same private checkpoint. Omit the home session file
  for an open local fixture. It follows the same file rules as the service
  credential. Each slice defaults to 250 entries. The command reserves up
  to 4,500 entries including overhead per UTC day per checkpoint, allowing
  two object reads per entry. Actual D1 costs depend on the data and cache.
  Continue on the next day when the allowance runs out. Unchanged addresses
  retain their results across epochs. Start another pass with a fresh file
  on another day. Read the summary on stderr and JSON on stdout. A
  completed pass has `complete` true. Inspect `differences` even on exit zero.
  JSON bodies are compared after decoding. Disabled recordings are omitted
  from lists before comparison. So are recordings that only the Worker has,
  which the speech consumer made for its switches. `made_remotely` counts them.
  When sign-in is on, compare against a second server on loopback without an
  authentication configuration, over a copy of the store.

Exercise the bridge with generated data and local workerd from the repository root.

```sh
nix develop -c cargo build --locked
nix develop -c just cloudflare-test
nix develop -c bash -c 'cd worker && bun ../tests/remote.ts'
```

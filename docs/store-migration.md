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

1. Run `liveview sync` of the **earlier** version once. It removes rows that
   belong to nothing, which the import refuses.
2. Stop the sync. Wait until no narration is running, then save what the server
   answers:

   ```bash
   mkdir -p /srv/export/objects
   curl -fsS "$OLD_SERVER/api/dag" > /srv/export/dag.json
   ```

3. Stop the server of the earlier version. From here on readers keep their
   progress on the device and send it later.
4. Export the rows and the objects:

   ```bash
   psql "$DATABASE_URL" -X -v dir=/srv/export -f export.sql
   rclone copy remote:liveview /srv/export/objects
   ```

5. Import, with the same `LIVEVIEW_TTS_VOICE` as the server has:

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
   the audio switch. It prints
   the differences and exits with an error if there is any. The store has no
   `liveview.db` until all of it is right. Run the command again after the cause
   is removed; a store that is complete is never overwritten.

6. Start this version with `LIVEVIEW_STORE_DIR=/srv/liveview`, for the server,
   the sync and the other commands. `/api/root` answers the same root as before
   with an epoch that is one higher. Devices fetch the manifest and those lists
   again, and nothing else.
7. Run `liveview sync`. It reports `0 put` for an unchanged corpus.

If step 5 names an object that is missing, the earlier store has lost it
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

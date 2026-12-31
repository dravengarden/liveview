---
type: living
status: current
description: Server delivery, persistence, preview, and HTTP request policy.
---
# Server and storage

### req-sv0001: Deployed storage boundary

The deployed Axum server MUST load its catalog and its content from one store
directory, `LIVEVIEW_STORE_DIR`: the SQLite file `liveview.db`, the objects
under `objects/` and the narration scripts under `scripts/`. It creates what is missing and brings the schema up to date;
it refuses a schema that it does not know, and it does not fall back to a local
book directory. A file of an earlier schema version moves in place, in one
transaction: audio, voices and every address of a resource stay. If the text of a
chapter cannot be read, it does not move and stays as it was. SQLite holds book, rendition, edition, chapter, asset,
reading-state and job rows. A chapter's source and rendered content are one
compressed object, named by the BLAKE3 hash of its content before compression.
See `src/bootstrap.rs`, `src/store/sql/schema.sql` and
[ADR 0014](../decisions/adr-0014-sqlite-and-plain-files.md).

Every write MUST be one batch of statements that applies as a whole or not at
all, with no read in between, so that the same statements run on Cloudflare D1.
Acknowledged writes survive a power failure. Reading does not wait for writing.
The sign-in database is a separate file.

- Verified-by: `test:src/store/db.rs::an_error_undoes_the_whole_batch`
- Verified-by: `test:src/store/db.rs::every_statement_fits_the_schema`
- Verified-by: `test:src/store/db.rs::a_file_is_reopened_private_and_a_newer_one_is_refused`
- Verified-by: `test:src/store/migrate.rs::a_file_of_version_1_moves_in_place`
- Verified-by: `test:src/store/migrate.rs::a_text_that_cannot_be_read_stops_the_migration`
- Verified-by: `test:src/store/sqlite.rs::a_lost_body_is_an_error_and_not_an_empty_chapter`

### req-sv0002: Content-addressed bytes

Shared blob writes MUST register an asset by BLAKE3 hash, MIME type and byte
size before storing the bytes under that hash. Registration refreshes the
GC grace window; an object that is being deleted cannot be registered, and its
writer waits until it is gone. A registration succeeds only when its row is
there and not condemned. A batch that attaches objects to a row applies only
while all of them are registered, because a writer may have been suspended for
longer than the grace window. An object's file is complete or absent, and never
changes. Artwork routes serve stored bytes rather than a URL-derived identity;
absent artwork returns 404.

A chapter's body is named by what it says, so rendering MUST give the same bytes
for the same source in every process of one version. A stored body whose source
and render version are unchanged is not rendered again.

- Verified-by: `test:src/content/renderer.rs::a_body_has_the_same_bytes_in_every_process`
- Verified-by: `test:src/http/tests.rs::artwork_routes_serve_stored_bytes_and_404_when_absent`
- Verified-by: `test:src/store/publish.rs::a_condemned_object_is_written_again_only_after_it_is_gone`
- Verified-by: `test:src/store/sqlite.rs::a_registration_that_meets_a_deletion_leaves_a_row`

### req-sv0003: Preview delivery

`liveview preview` MUST use the same HTTP router over filesystem content and
blob adapters, without requiring a content store. Preview renders
local source on demand. Request paths must remain within the book; absolute
components and traversal are rejected.

- Verified-by: `test:src/http/tests.rs::request_paths_reject_traversal_and_absolute_components`
- Verified-by: `test:src/http/tests.rs::preview_cannot_read_files_outside_the_book`

### req-sv0004: Native and configured HTTP origins

CORS MUST allow `lvsync://localhost` and the compatibility origin
`tauri://localhost`. Additional origins come from an explicit allowlist;
wildcards are refused. Apply the policy to both API and static/OTA routes;
conditional requests may use If-None-Match. Preflights MUST advertise a maximum
age of 7200 seconds and allow requested names matching `^x-lv-[a-z0-9_-]{16}$`
alongside Authorization, Content-Type, If-None-Match and X-LiveView-APM-Token,
whether or not an edge key is configured.

- Verified-by: `test:src/http/policy_tests.rs::cors_allows_only_exact_edge_header_names_alongside_known_headers`
- Verified-by: `test:src/http/access_tests.rs::an_app_signs_in_with_a_verifier_only_it_knows`
- Verified-by: `test:src/http/policy_tests.rs::http_policy_defaults_to_native_shell_origins_without_authentication`
- Verified-by: `test:src/http/policy_tests.rs::http_policy_accepts_exact_origins_and_rejects_wildcards`
- Verified-by: `test:src/http/policy_tests.rs::cors_returns_only_an_explicit_allowed_origin`
- Verified-by: `test:src/http/policy_tests.rs::cors_allows_lvsync_localhost_and_if_none_match`

### req-sv0005: Optional request authentication

When configured, the access token MUST protect API and WebSocket routes with
an exact Bearer credential check. Token-file configuration takes precedence
over the direct token. This is optional defense in depth for trusted proxy
deployments, not a per-user authorization model. APM ingestion has its own
credential policy.

- Verified-by: `test:src/http/policy_tests.rs::access_token_protects_api_routes`
- Verified-by: `test:src/http/policy_tests.rs::secret_eq_requires_the_exact_secret`
- Verified-by: `test:src/http/tests.rs::apm_ingest_works_behind_the_access_token_proxy`

### req-sv0006: Byte transport

Blob and media delivery MUST preserve byte-range semantics and length.
Only eligible textual API responses are compressed; partial responses must
not be compressed. Text that is stored as gzip is sent as it is stored, with
`Content-Encoding: gzip`, so a client sees the bytes that name it.

Content is for one signed-in reader, so no answer with content MUST allow a
shared cache: `/api/blob/<hash>` is `private, max-age=31536000, immutable`,
artwork and media with other addresses are `private` for an hour, and packs and
the manifest are asked for again each time, with an ETag.

- Verified-by: `test:src/http/tests.rs::blob_keeps_length_and_ranges_when_client_accepts_gzip`
- Verified-by: `test:src/http/tests.rs::blob_range_requests_read_only_the_range`
- Verified-by: `test:src/http/tests.rs::only_textual_api_bodies_are_compressible`
- Verified-by: `test:src/http/manifest_tests.rs::a_stored_text_is_served_as_the_bytes_that_name_it`
- Verified-by: `test:src/server/bytes.rs::in_memory_ranges_follow_rfc_9110`

### req-sv0007: Store error semantics

Content-store failures MUST surface as service-unavailable responses rather
than masquerading as missing content or a successful empty catalog.

- Verified-by: `test:src/http/tests.rs::store_errors_surface_as_service_unavailable`

### req-sv0008: Reader distribution

Embedded builds MUST serve the reader and native app bundle, exposing the
entry bundle filename as the version identifier. The OTA manifest supports
conditional requests; embedded assets under the hashed assets directory
are immutable, while entry HTML and the service worker revalidate.

- Verified-by: `test:src/http/policy_tests.rs::entry_bundle_accepts_flat_native_and_nested_pwa_paths`

### req-sv0009: Catalog refresh

After sync, the server replaces its catalog and sends a WebSocket tree update.
It MUST notice every sync by itself, also one that ran while the server started
or could not read the store: it compares the deployment in the store with the
one its catalog was loaded from. A failed reload must not replace the last
successfully loaded catalog, and is tried again. A catalog is of one
deployment: it is read again when a sync was published in between, and a load
that began earlier never replaces a newer catalog.

- Verified-by: `test:src/store/db.rs::a_watch_sees_the_writes_of_others`
- Verified-by: `test:src/bootstrap.rs::a_running_server_notices_a_sync`
- Verified-by: `test:src/server/catalog.rs::a_catalog_never_mixes_two_libraries`

### req-sv0010: Moving in from PostgreSQL

`liveview import-store` MUST fill a new store from the export of an earlier
version's PostgreSQL store, and compare every row, every text and every object
with it before the store gets its name. Any difference, a missing row or object
included, stops the import and leaves no store that a server could open. What the
old tables of narration said becomes scripts, finished voices and the audio
switches (req-sp0010), and that is compared too. The lists of voices name the
switch, so the epoch is one higher than before. What an
earlier attempt left is not trusted: objects and derivatives are compared with
the source again. One import works in a directory at a time, and an existing
store is never written. With the `/api/dag` answer of the earlier server, the
import also compares what a server would answer, and names each kind of resource
that differs. Only the addresses of the lists of voices and contents may differ,
because they also depend on the switches and on the environment of the server, and
those of transcripts that borrow the script of the default language (req-sv0011).
The way back carries what the reader wrote, and there the newer value wins, and of two with the same time the one that comes back. See
[Moving a store from PostgreSQL](../../docs/store-migration.md).

- Verified-by: `test:src/store/transfer.rs::an_import_keeps_every_value`
- Verified-by: `test:src/store/transfer.rs::an_import_writes_scripts_voices_switches_and_packs`
- Verified-by: `test:src/store/transfer.rs::any_difference_stops_the_import`
- Verified-by: `test:src/dag_check.rs::lists_that_name_voices_may_have_other_addresses`
- Verified-by: `test:src/dag_check.rs::a_transcript_may_name_the_script_of_the_default_language`
- Verified-by: `test:src/dag_check.rs::a_difference_is_named_by_its_kind`
- Verified-by: `test:src/store/transfer.rs::a_retry_takes_derivatives_from_the_source`
- Verified-by: `test:src/store/transfer.rs::a_second_import_does_not_disturb_the_first`
- Verified-by: `test:src/store/transfer.rs::a_chapter_without_its_text_columns_is_refused`
- Verified-by: `test:src/store/transfer.rs::a_file_with_fewer_rows_than_were_counted_is_refused`
- Verified-by: `test:src/store/transfer.rs::the_reader_state_has_what_the_reader_wrote`

### req-sv0011: Packs

`GET /api/pack/<slug>` MUST answer every text of a book in one gzip file, and
`GET /api/pack` every list of the manifest, for a device that has few of them.
Each line is one JSON object: `hash`, the address of a resource in the manifest;
`kind`; `digest`, the BLAKE3 hash of the bytes that the resource's own URL
answers with; and those bytes as the string `body`. So a line can be checked and
kept without the lines around it.

A chapter without a narration script of its own language has the transcript of the
default language's script, and its address names that language and script. So
another default language moves the address, and the pack is built again with it.

A publish builds the pack of a book when a text or the default language changed,
or when the book has none, and names it in the same batch as the new texts. A book
that lost its last text loses its pack. New audio does
not build one: a pack may lack the newest marks, or have marks that nobody lists
any more. The list pack is built once for each root and kept in memory. Whoever
misses a resource after a pack asks for that resource itself, and a server or a
book without a pack answers 404. The manifest names no pack. See
`src/store/packs.rs`.

- Verified-by: `test:src/store/packs.rs::a_pack_has_a_line_for_each_body`
- Verified-by: `test:src/store/packs.rs::a_transcript_is_that_of_the_narration_script`
- Verified-by: `test:src/http/manifest_tests.rs::packs_carry_what_the_single_addresses_answer`
- Verified-by: `test:src/sync/run.rs::a_pack_follows_the_default_language_and_goes_with_the_last_text`
- Verified-by: `test:src/sync/run.rs::a_new_text_builds_the_pack_of_its_book_and_new_audio_does_not`

---
type: living
status: current
description: Incremental corpus publication, deploy identity, reconciliation, and garbage collection.
---
# Publication

### req-pb0001: Corpus reconciliation

`liveview sync` MUST resolve the corpus into books, renditions, language
editions and file leaves, compare the leaves with the chapter rows, and store
the objects of what changed. It then changes all rows and the deploy root in one
batch: structure, sidebar trees, chapters with their narration scripts, book
packs and removals. Readers see the previous library or the new one, never a mix, and
a run that stops early has changed nothing they can see. Collection of orphaned
assets follows. See `src/sync/run.rs` and `src/store/publish.rs`.

One sync publishes at a time. It locks the store's directory for its whole run
and holds a lease in the database that ends by itself when the process is gone. The batch applies only while the lease is held, the deploy root
and the narration settings are the ones the run decided from, and every object
it refers to is registered; otherwise the run decides again or fails.

- Verified-by: `test:src/store/publish.rs::a_publish_applies_everything_and_moves_the_epoch`
- Verified-by: `test:src/store/publish.rs::nothing_is_applied_when_the_fence_does_not_hold`
- Verified-by: `test:src/store/publish.rs::an_error_in_the_batch_leaves_the_old_library`
- Verified-by: `test:src/store/publish.rs::only_one_publisher_holds_the_lease`
- Verified-by: `test:src/sync/run.rs::a_failed_sync_leaves_the_library_as_it_was`

### req-pb0002: Merkle identity

The deploy DAG MUST use BLAKE3 leaf and tree identities, with tree children
sorted independently of insertion order. Leaf identity includes path, source
content hash and kind (including applicable renderer/encoding/voice versions).
Unchanged subtrees are reusable; a changed leaf changes its ancestor identities.

- Verified-by: `test:src/sync/merkle.rs::root_is_order_independent`
- Verified-by: `test:src/sync/merkle.rs::content_change_changes_root`
- Verified-by: `test:src/sync/merkle.rs::identical_subtrees_dedup_to_one_node`
- Verified-by: `test:src/sync/run.rs::a_sync_applies_only_what_changed`

### req-pb0003: Book catalog identity

Each book subtree MUST include a catalog marker covering its metadata,
including author-owned tags, rendition and layout metadata and artwork
hashes. A metadata-only edit changes that book and deploy root even when
no chapter puts or deletes are needed. Creation and update timestamps are
maintained against book subtree changes.

- Verified-by: `test:src/sync/run.rs::catalog_artwork_changes_deploy_root_without_content_operations`
- Verified-by: `test:src/sync/run.rs::catalog_tags_change_deploy_root_without_content_operations`
- Verified-by: `test:src/sync/run.rs::catalog_layout_hash_is_stable_across_map_insertion_order`
- Verified-by: `test:src/store/publish.rs::a_book_is_updated_only_when_its_subtree_changes`

### req-pb0004: Artwork in the replica DAG

Covers, backdrops and derived card backdrops MUST be stored by content hash.
The live DAG enumerates artwork resources with their blob identity and book
association alongside chapter resources so replicas can track them offline.

- Verified-by: `test:src/artwork.rs::card_backdrop_is_small_opaque_and_deterministic`
- Verified-by: `test:src/http/policy_tests.rs::artwork_resource_is_content_addressed_and_book_scoped`

### req-pb0005: Live rows are authoritative

A deploy root is evidence of a previous publication, not proof that the current
chapter rows match. Every sync MUST compare each leaf with its row, testing
content, the registration of its object and, for rendered leaves, render
version, and write the missing or drifted ones again also under an unchanged
root. Repair mode additionally looks for the object's file. Delete rows absent
from the desired corpus; do not delete a path still present. Removed
books/renditions/editions are pruned.

- Verified-by: `test:src/sync/run.rs::row_gate_requires_matching_content_and_render_version`
- Verified-by: `test:src/sync/run.rs::rows_that_differ_from_the_corpus_are_reconciled_under_the_same_root`
- Verified-by: `test:src/sync/run.rs::a_lost_object_is_written_again`
- Verified-by: `test:src/sync/run.rs::books_and_editions_that_left_the_manifest_go`

### req-pb0006: Opaque live manifest token

Clients MUST treat the manifest root as an opaque equality token, not a
Merkle digest of every live resource. The store combines deploy root and
content epoch, retaining the bare root when epoch is zero. Each completed
deploy advances the epoch; asynchronous changes such as completed audio
also advance it. Root/DAG conditional reads and server DAG caching use
the token. See [ADR 0001](../decisions/adr-0001-manifest-root-epoch-token.md).

- Verified-by: `test:src/store/sqlite.rs::manifest_root_is_the_bare_root_until_the_epoch_moves`
- Verified-by: `test:src/http/policy_tests.rs::manifest_etag_accepts_strong_weak_and_lists`

### req-pb0007: Garbage collection

GC MUST consider current chapter references, chapter bodies, sidebar trees,
current-content speech variants and book artwork, not just the deploy DAG. Only
asset rows last touched before the grace cutoff (currently 30 minutes) qualify.
The publisher condemns them in one statement that rechecks reference and age;
a condemned asset cannot be registered or referred to. It then deletes the
object, and the row last, so an interrupted collection is finished by the next
one. Writers register before they store.

Only the publisher deletes, and only while no other can publish. The database
lease is not enough for that: a publisher that is suspended after it looked at
its lease may delete an object that its successor has written again. The lock of
the directory excludes it, because a suspended process keeps the lock and the
kernel drops it when the process ends. A deployment without a file system
(Cloudflare D1 and R2) has no such lock. It MUST NOT delete on the strength of
the lease alone; one actor that handles a single request at a time, such as a
Durable Object, has to make both the deletions and the registrations.

- Verified-by: `test:src/store/publish.rs::garbage_is_collected_after_its_grace_period`
- Verified-by: `test:src/store/publish.rs::a_condemned_object_is_written_again_only_after_it_is_gone`
- Verified-by: `test:src/store/publish.rs::a_suspended_publisher_has_no_successor`
- Verified-by: `test:src/store/jobs.rs::variants_keep_their_objects_and_go_with_their_script`
- Verified-by: `test:src/sync/run.rs::an_interrupted_collection_does_not_block_the_next_sync`

### req-pb0008: Audio repair and publication completion

Sync MUST reconcile audio work rather than block on synthesis. A missing
audio/marks asset registration can trigger re-baking; repair mode additionally
looks for the files and checks timing-mark counts against current speech units;
a recording that does not fit plays until it is made again. The published batch
ends the work for texts that are gone, and new work is queued right after it; what
a sync cannot queue any more is found later (req-sp0008). Sync succeeds once the
batch is applied; the running server notices it by itself. A cleanup that fails,
before or after the batch, is a warning and is left to a later run.

- Verified-by: `test:src/sync/run.rs::audio_that_cannot_be_served_is_made_again`
- Verified-by: `test:src/sync/run.rs::a_deleted_chapter_takes_its_narration_job_along`
- Verified-by: `test:src/sync/run.rs::a_failed_cleanup_does_not_fail_the_sync`

### req-pb0009: Portable catalog tags

Manifests MUST accept omitted tags as empty. Provided keywords are trimmed,
validated as lowercase alphanumeric/dot/underscore/hyphen IDs, sorted and
deduplicated. Each dot segment must contain a letter or digit. Limit tags to
128 distinct IDs of at most 64 characters each. A dotted keyword opts into
a dynamically derived facet; no fixed taxonomy or collection inference
belongs in tag normalization. See
[ADR 0004](../decisions/adr-0004-schema-validity-vs-editorial-policy.md).

- Verified-by: `test:src/tags.rs::normalize_tags_sorts_deduplicates_and_accepts_precise_keywords`
- Verified-by: `test:src/tags.rs::tag_fixtures_match_web_facet_derivation`

## Known Implementation Deviations

- **S04 — Sync does not enforce the production checker gate.** The
  `check_source` loop in `src/sync/run.rs` logs every diagnostic at warning
  level and increments `check_warnings`, including error-severity findings.
  Sync continues. `liveview gate` is a separate blocking CLI boundary
  (`src/check/gate.rs`, `src/main.rs`); callers must run it externally before
  publication to enforce production policy. This repository's sync command
  does not invoke it or establish that an external deployment did so.

### req-pb0010: Offline document rendering

`liveview render` MUST return the same page and block list as the workspace
renderer, without publishing. Rust MUST check the package version and block
contract before sending a document, bound worker count, request size and
duration, and isolate a failed exchange to its named document. A document
problem remains part of a successful preview.

- Verified-by: `test:src/content/document.rs::mismatch_refuses_input`
- Verified-by: `test:src/content/document.rs::a_failed_document_does_not_lose_the_next_one`

### req-pb0011: Two chapter representations

A sync MUST publish the old representation for every book and may additionally
publish version 2 for the text Markdown chapters of selected books. Both
representations, the resource index and the root MUST change in the same
fenced batch. A renderer error MUST identify the file and line, preserve
the affected book's previous publication and let other books publish.
An unchanged chapter with unchanged dependencies MUST reuse its body.
The reader body MUST carry the HTML and an address for the complete
block index without duplicating source or block text. Both addresses are
BLAKE3 of the respective uncompressed JSON. The block index is retained for
on-demand access and MUST NOT be a required offline download.

Only a reader explicitly requesting `body=2` may receive the new representation.
Its manifest MUST identify the complete set of resources required by each
chapter. The device keeps the previous complete copy until the replacement
and all dependencies are present. The publisher MUST retain every referenced
object and preserve narration identity across a representation change.
See [publication and rollback](../../docs/store-migration.md#chapter-bodies).

With `sync --body-v2 BOOK --narration-dir DIR`, each optional pair under
`DIR/BOOK/text/LANG/` consists of `chapter.md.mp3` and `chapter.md.json`.
The JSON is a Narrakit schema 1 bundle with embedded timings, positive
integer `audio.durationMs` and the chapter language and contract. Every
unit's `block` and `blockHash` MUST match one block's `id` and `hash`.
A mismatch MUST publish the text without the recording and name the
chapter in a warning. A supplied directory replaces the recording set.
Without one, an existing recording survives while its blocks match.
A recording failure MUST warn with the chapter and allow text publication.
When an import fails, keep the previous pair only if it still matches.
Reuse requires both registered objects to exist, including during repair.
A missing object or registration drops both references with a warning.

The publisher MUST remux the MP3 into CAF without re-encoding. Only
the version 2 document in the book manifest and DAG carries `recording`
beside `blocks`. It contains `duration_ms`, `sound` and `bundle`. Each
resource carries `hash`, `url`, `bytes` and `mime` (`audio/x-caf` and
`application/vnd.narrakit.bundle+json` respectively). Both resources MUST
participate in the deploy root, backup, export and garbage collection.
Import MUST leave ordinary speech, its jobs, voice and marks independent.

- Verified-by: `test:src/sync/run.rs::recording_uses_caf_and_is_backed_up_with_its_bundle`
- Verified-by: `test:src/sync/run.rs::recording_survives_ordinary_synthesis`
- Verified-by: `test:src/sync/run.rs::recording_remux_failure_keeps_only_matching_audio_and_publishes_text`
- Verified-by: `test:src/sync/run.rs::recording_repair_drops_either_missing_object_or_registration`
- Verified-by: `test:src/sync/run.rs::recording_never_replaces_legacy_marks_even_after_rollback`
- Verified-by: `test:src/sync/run.rs::recording_rejects_a_stale_unit_and_keeps_publishing_text`
- Verified-by: `test:src/sync/run.rs::default_publication_preserves_every_object_and_script`
- Verified-by: `test:src/sync/run.rs::a_document_error_keeps_its_book_and_publishes_the_others`
- Verified-by: `test:src/sync/run.rs::both_readers_share_speech_but_only_one_gets_the_new_body`

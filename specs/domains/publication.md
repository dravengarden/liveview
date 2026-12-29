---
type: living
status: current
description: Incremental corpus publication, deploy identity, reconciliation, and garbage collection.
---
# Publication

### req-pb0001: Corpus reconciliation

`liveview sync` MUST resolve the corpus into books, renditions, language
editions and file leaves; upsert structure and artwork, ingest narration
sidecars, build the sidebar trees, plan changes, apply and enqueue work,
remove obsolete content, collect orphaned assets, then advance the deploy
root and notify the server. This is resumable reconciliation, not a single
atomic corpus transaction. See `src/sync/run.rs`.

### req-pb0002: Merkle identity

The deploy DAG MUST use BLAKE3 leaf and tree identities, with tree children
sorted independently of insertion order. Leaf identity includes path, source
content hash and kind (including applicable renderer/encoding/voice versions).
Unchanged subtrees are reusable; a changed leaf changes its ancestor identities.

- Verified-by: `test:src/sync/merkle.rs::root_is_order_independent`
- Verified-by: `test:src/sync/merkle.rs::content_change_changes_root`
- Verified-by: `test:src/sync/merkle.rs::identical_subtrees_dedup_to_one_node`
- Verified-by: `test:src/sync/diff.rs::one_changed_leaf_only_touches_that_leaf`

### req-pb0003: Book catalog identity

Each book subtree MUST include a catalog marker covering its metadata,
including author-owned tags, rendition and layout metadata and artwork
hashes. A metadata-only edit changes that book and deploy root even when
no chapter puts or deletes are needed. Creation and update timestamps are
maintained against book subtree changes.

- Verified-by: `test:src/sync/run.rs::catalog_artwork_changes_deploy_root_without_content_operations`
- Verified-by: `test:src/sync/run.rs::catalog_tags_change_deploy_root_without_content_operations`
- Verified-by: `test:src/sync/run.rs::catalog_layout_hash_is_stable_across_map_insertion_order`

### req-pb0004: Artwork in the replica DAG

Covers, backdrops and derived card backdrops MUST be stored by content hash.
The live DAG enumerates artwork resources with their blob identity and book
association alongside chapter resources so replicas can track them offline.

- Verified-by: `test:src/artwork.rs::card_backdrop_is_small_opaque_and_deterministic`
- Verified-by: `test:src/http/policy_tests.rs::artwork_resource_is_content_addressed_and_book_scoped`

### req-pb0005: Live rows are authoritative

A stored Merkle node is evidence of a previous application, not proof that
the current chapter row matches. Reconciliation MUST widen the diff to
include missing or drifted rows, testing content and, for rendered leaves,
render version. Delete actual rows absent from the desired corpus; do not
delete a path still present. Removed books/renditions/editions are pruned.

- Verified-by: `test:src/sync/run.rs::row_gate_requires_matching_content_and_render_version`
- Verified-by: `test:src/sync/run.rs::unchanged_root_still_reapplies_drifted_rows`
- Verified-by: `test:src/sync/diff.rs::a_path_still_in_the_new_corpus_is_never_deleted`
- Verified-by: `test:src/sync/diff.rs::removed_book_deletes_all_its_leaves`

### req-pb0006: Opaque live manifest token

Clients MUST treat the manifest root as an opaque equality token, not a
Merkle digest of every live resource. PostgreSQL combines deploy root and
content epoch, retaining the bare root when epoch is zero. Each completed
deploy advances the epoch; asynchronous changes such as completed audio
also advance it. Root/DAG conditional reads and server DAG caching use
the token. See [ADR 0001](../decisions/adr-0001-manifest-root-epoch-token.md).

- Verified-by: `test:src/store/pg.rs::manifest_root_is_the_bare_root_until_the_epoch_moves`
- Verified-by: `test:src/http/policy_tests.rs::manifest_etag_accepts_strong_weak_and_lists`

### req-pb0007: Garbage collection

GC MUST consider current chapter references, current-content speech
variants and book artwork, not just the deploy DAG. Only asset rows last
touched before the grace cutoff (currently 30 minutes) qualify. Recheck
reference and age conditions under a row lock before deleting the object
and its asset row. Writers register before upload. Superseded Merkle nodes
are pruned best-effort after advancing the root.

### req-pb0008: Audio repair and publication completion

Sync MUST reconcile audio work rather than block on synthesis. A missing
audio/marks asset registration can trigger re-baking; repair mode additionally
checks timing-mark counts against current speech units. Publish the deploy
root after reconciliation; if the reload notification fails, report failure
even if the content has already committed.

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

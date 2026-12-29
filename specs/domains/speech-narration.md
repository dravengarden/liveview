---
type: living
status: current
description: Inherited speech settings, stable narration keys, audio representation, and durable generation.
---
# Speech and narration

### req-sp0001: Sparse speech policy

Speech settings MUST inherit field by field from global, book and rendition
scopes, applying the language override at each scope. Chapter overrides are
applied afterward in the same scope order, with language-qualified chapter
keys winning over unqualified keys within a scope. Missing fields inherit;
explicit empty pronunciation maps clear inherited replacements. Report the
effective field sources. A declared non-default manifest policy is applied
by sync; absent policy preserves server configuration.

- Verified-by: `test:src/speech.rs::sparse_scope_inheritance_and_restoring_a_field`
- Verified-by: `test:src/speech.rs::explicit_empty_pronunciations_clear_inherited_rules`

### req-sp0002: Voice and recipe validation

Speech options MUST reject unknown fields and enforce valid voice IDs,
one to eight distinct voices when specified, compatible explicit default
within a scope's list, permitted bitrates and speed bounds (50–150 percent).
An inherited legacy voice is language-aware; encoding overrides alone
must preserve the inherited voice where language-compatible.

- Verified-by: `test:src/speech.rs::invalid_settings_and_unknown_fields_are_rejected`
- Verified-by: `test:src/speech.rs::encoding_overrides_preserve_the_inherited_legacy_voice`
- Verified-by: `test:src/speech.rs::inherited_voices_only_serve_editions_in_their_language`

### req-sp0003: Stable generation recipes

The scheduling policy (all/on_demand) MUST be separate from audio identity.
Explicit recipes include voice, synthesis revision, pronunciations, omitted
speakers, bitrate and speed, encoded as speech-v1 JSON and identified by
BLAKE3 of that encoding. Default 96 kbps and 100 percent speed fields are
omitted for identity compatibility. Bare voice IDs remain supported.

- Verified-by: `test:src/speech.rs::output_settings_invalidate_only_changed_recipes`

### req-sp0004: Canonical audio representation

Canonical generated audio MUST use MP3 in CAF (`audio/x-caf`), paired with
JSON timing marks as independently content-addressed assets. Legacy compact
encoding is mono 24 kbps MP3; explicit Edge recipes use their configured
bitrate, mono at 24 kHz, and Kokoro MP3 is remuxed without re-encoding.
The synthesized intermediate MP3 is not separately persisted. Changes to
canonical encoding require a corresponding encoding identity change.

- Verified-by: `test:src/http/audio.rs::canonical_audio_variant_is_muxable_by_ffmpeg`

### req-sp0005: Content-addressed narration sidecars

The authoring sidecar at `.narration/<lang>.json` MUST map resource keys to
spoken text and optional provenance. Keys are the first 32 hexadecimal
characters of BLAKE3 of language, NUL, resource kind, NUL and source with
whitespace collapsed to single spaces. Identical normalized resources in
the same language and kind share a key independent of surrounding prose.
Missing sidecars load as empty; malformed sidecars produce a load error.
Resolve by key at synthesis; the server does not generate resource narration.

- Verified-by: `test:src/content/narration.rs::key_is_stable_and_whitespace_insensitive`
- Verified-by: `test:src/content/narration.rs::key_separates_lang_kind_and_content`
- Verified-by: `test:src/content/narration.rs::store_resolves_and_misses`
- Verified-by: `test:src/content/narration.rs::sidecar_missing_file_is_empty_not_error`

### req-sp0006: Speech alignment

Audiobooks MUST synthesize curated script sentences and text read-aloud
must synthesize displayed Markdown speech units, preserving their unit
order for timing-mark alignment. Text units use the narration lookup for
non-prose resources and silent step-over where no speech is available.

- Verified-by: `test:src/server/synthesis.rs::audiobook_speaks_its_script_sentence_by_sentence`
- Verified-by: `test:src/server/synthesis.rs::text_read_aloud_speaks_one_clip_per_unit`
- Verified-by: `test:src/server/audio.rs::batch_alignment_rejects_missing_reordered_and_overlapping_units`

### req-sp0007: Durable default-audio workers

Sync MUST enqueue default-audio work rather than synchronously synthesize
the corpus. The deployed server drains the durable audio_tasks with
bounded parallelism, priority and an interactive slot, requeues interrupted
running tasks on startup, retries transient failures within bounded attempt
and revival policies, and supports manual retry. A completed bake records
audio and marks only against the matching chapter content and voice policy;
superseded jobs must not complete newer tasks. A bake whose objects were
collected before it was recorded records nothing and is attempted again.
Successful generation
notifies readers with ChapterReady. See `src/server/audio_worker.rs` and
`src/store/tasks.rs`.

- Verified-by: `test:src/store/tasks.rs::workers_that_claim_at_once_get_different_tasks`
- Verified-by: `test:src/store/tasks.rs::finishing_a_superseded_task_leaves_the_new_one_queued`
- Verified-by: `test:src/store/tasks.rs::audio_is_recorded_only_for_the_text_and_voice_it_was_made_from`
- Verified-by: `test:src/store/tasks.rs::failed_tasks_get_one_more_attempt_after_resting`

### req-sp0008: Durable speech variants and preparation

The optional speech variant queue MUST identify work by chapter coordinates,
recipe profile and source content. Personal alternatives do not replace
canonical chapter audio; a successful variant matching the current default
recipe also publishes to the chapter row and supersedes older default work.
Validate current policy on queueing; reuse or promote matching default
work when possible. Workers claim queued/expired leased work, renew leases,
and guard completion against superseded attempts. A result whose objects were
collected before it was recorded changes nothing, and the job runs again when
its lease has ended. Automatic preparation
scans chapters in bounded pages according to the effective generation
policy, with pause control and interactive generation still available.
A pass over an unchanged library writes no row and reads no chapter body:
it compares each chapter's stored preparation and queue state with its target
and reconciles only those that differ. That state is durable, so a restart
neither loses nor repeats work.
See `src/store/preparation.rs`, `src/store/speech.rs` and
`src/server/speech_worker.rs`.

- Verified-by: `test:src/store/preparation.rs::an_unchanged_library_is_neither_written_nor_read_in_full`
- Verified-by: `test:src/store/speech.rs::a_worker_whose_lease_ended_changes_nothing`
- Verified-by: `test:src/store/speech.rs::a_result_whose_objects_were_collected_is_made_again`
- Verified-by: `test:src/store/speech.rs::settings_changed_at_once_are_both_kept`
- Verified-by: `test:src/store/speech.rs::an_article_setting_removes_only_its_own_variants`
- Verified-by: `test:src/store/preparation.rs::every_change_is_still_picked_up_and_finished_audio_is_kept`

### req-sp0009: Compatibility with on-demand audio

The asynchronous path MUST coexist with legacy audio and marks HTTP
requests: these can still synthesize on a cache miss using a per-chapter
single-flight lock and the shared synthesis pipeline. Variant requests
use the durable queue instead. See [ADR 0002](../decisions/adr-0002-durable-speech-workers.md).

## Known Implementation Deviations

- **S05 — Sidecar-only changes can leave stale generated audio.** Sync
  upserts narration text independently of chapter leaves
  (`src/sync/run.rs`). A narration text edit under an unchanged key is
  resolved by fresh synthesis but is not part of chapter source or recipe
  identity. Default audio reuse and speech variant reuse can therefore keep
  an older audio/marks pair after a sidecar edit. Repair's unit-count check
  does not detect a same-count wording change. Do not infer that fresh
  narration lookup proves the stored audio has been regenerated.

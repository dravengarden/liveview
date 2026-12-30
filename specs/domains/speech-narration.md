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

Scheduling MUST be separate from audio identity. The switch of a book
(req-sp0010) decides what is made; `generation` in a stored or declared setting
is only read as that switch.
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
A publish resolves the keys for the scripts it writes (req-sp0011), from the
sidecars of all books: what one book says of a table holds for the same table in
another. The server does not generate resource narration.

- Verified-by: `test:src/content/narration.rs::key_is_stable_and_whitespace_insensitive`
- Verified-by: `test:src/content/narration.rs::key_separates_lang_kind_and_content`
- Verified-by: `test:src/content/narration.rs::store_resolves_and_misses`
- Verified-by: `test:src/content/narration.rs::sidecar_missing_file_is_empty_not_error`

### req-sp0006: Speech alignment

Audiobooks MUST speak curated script sentences and text read-aloud
must speak displayed Markdown speech units, preserving their unit
order for timing-mark alignment. Text units use the narration lookup for
non-prose resources and silent step-over where no speech is available.

- Verified-by: `test:src/store/scripts.rs::a_script_has_a_text_for_each_sentence_or_unit`
- Verified-by: `test:src/server/audio.rs::batch_alignment_rejects_missing_reordered_and_overlapping_units`

### req-sp0007: One durable queue of speech jobs

Audio that has to be made MUST be a row of `speech_jobs`, never work inside a
publish or a request of a reader. A job names a chapter, the script it says
and a profile. The empty profile is the default voice of the chapter, whose
result goes to the chapter; the job is then deleted. Any other profile names the
recipe of a voice a reader chose, and its result stays in the job. It never
replaces the chapter's own audio.

One statement claims the next job: what a reader waits for, then by priority,
fewest attempts and age. The claim has a random token and a lease that is
renewed. After a crash another worker takes the job, and the first can no longer
record, renew or fail anything. One worker slot takes only what a reader waits
for, and a pause stops only the rest. A result is recorded in one batch, only for
the script, the settings and the claim it was made for. A default job follows the
voice settings as they are when it is claimed; if they change while it runs, it
runs again without a failed attempt. Nothing is claimed or recorded for a book
that is off, and a worker that finds its claim gone stops at its next renewal,
half a minute later at most. A result whose objects were collected before
it was recorded changes nothing, and the job runs again when its lease has ended.

An automatic job gets four attempts, and one more each hour for a week, because
an outage of the provider uses all of them up within seconds. A job that a reader
asked for gets one, and nothing but the reader asks again. A finished job moves the epoch
of the manifest and is announced with ChapterReady. See `src/store/jobs.rs` and
`src/server/speech_worker.rs`.

- Verified-by: `test:src/store/jobs.rs::workers_that_claim_at_once_get_different_jobs`
- Verified-by: `test:src/store/jobs.rs::a_worker_whose_lease_ended_changes_nothing`
- Verified-by: `test:src/store/jobs.rs::a_result_whose_objects_were_collected_is_made_again`
- Verified-by: `test:src/store/jobs.rs::a_result_for_a_removed_voice_is_refused`
- Verified-by: `test:src/store/jobs.rs::a_result_for_an_older_default_voice_is_made_again_with_the_new_one`
- Verified-by: `test:src/store/jobs.rs::a_setting_that_does_not_concern_a_job_does_not_stop_it`
- Verified-by: `test:src/store/jobs.rs::a_pause_stops_only_what_nobody_waits_for`
- Verified-by: `test:src/store/jobs.rs::failed_jobs_get_one_more_attempt_after_resting`
- Verified-by: `test:src/store/jobs.rs::a_request_brings_the_rest_of_its_book_forward`
- Verified-by: `test:src/store/jobs.rs::a_job_of_a_book_that_is_off_is_not_done`
- Verified-by: `test:src/server/speech_worker.rs::work_that_is_not_wanted_any_more_stops`

### req-sp0008: What is queued

Work MUST be found by one query and not by a scan of the library: the chapters of
the books that are on, with a script, without audio for that script, and without
a job. It runs after a publish, when a book is switched on, when the server
starts and once a day, so it also repairs what an interruption left undone. For
an unchanged library it writes nothing and reads no chapter. The statement that
queues proves again that the audio is missing. A failed job is
still a job, so it is not queued again without end.

Another default voice, by a setting on the server or a declaration of the book,
MUST queue the chapters whose voice it changes and no other, in the batch that
makes the change, because no later search would find them. The old recording
plays until the new one is there. Another fallback voice of the server
(`LIVEVIEW_TTS_VOICE`) only applies to audio that is made from then on.

- Verified-by: `test:src/store/jobs.rs::an_unchanged_library_is_not_written`
- Verified-by: `test:src/store/jobs.rs::settings_changed_at_once_are_both_kept`
- Verified-by: `test:src/store/jobs.rs::an_article_setting_removes_only_its_own_variants`
- Verified-by: `test:src/store/jobs.rs::an_encoding_setting_keeps_the_voice_of_the_rendition`
- Verified-by: `test:src/sync/run.rs::a_declared_voice_makes_the_audio_of_its_book_again`
- Verified-by: `test:src/sync/run.rs::audio_that_cannot_be_served_is_made_again`
- Verified-by: `test:src/sync/run.rs::a_publish_queues_its_changed_voices_itself`
- Verified-by: `test:src/store/jobs.rs::a_backfill_looks_again_before_it_queues`

### req-sp0009: Audio by request

`GET /api/audio` and `GET /api/marks` MUST serve the recording a chapter has,
whatever its voice and whatever the switch says. Without one they make it only
for a book that is on, with a single-flight lock for each chapter; for a book
that is off, or a chapter that says nothing, they answer 404 and start nothing.
The recording is kept only if the book is still on and the chapter still has none.
A worker may be making the same chapter at that time. Then one of them works in
vain, and neither replaces what the other has recorded.
The voice of a request goes through the queue instead. See
[ADR 0002](../decisions/adr-0002-durable-speech-workers.md).

- Verified-by: `test:src/store/jobs.rs::audio_is_recorded_only_for_the_script_and_voice_it_was_made_from`
- Verified-by: `test:src/store/jobs.rs::a_worker_does_not_replace_what_a_request_recorded`
- Verified-by: `test:src/http/manifest_tests.rs::the_audio_of_a_book_is_switched`

### req-sp0010: The audio switch of a book

The server MUST make audio only for the books whose audio is on, whoever asks.
Off ends the work that is not finished and refuses a running result. It never
deletes a recording: what is there stays listed, stored and playable. On queues
what is missing, the chapter that the reader has open first, the ones after it
next, and gives what failed another try. `PUT /api/audio/<slug>` with
`{"on": bool, "first": "<rendition>/<lang>/<path>", "ts": <ms>}` sets it, and
`/api/speech/<slug>` tells it as `audio_on`. It moves the epoch, so that every
device learns of it. `ts` is when the reader chose: a choice that waited on a
device loses to a later one, and the answer is 204 either way. A choice is one
batch, so the later one decides in whatever order two of them arrive.

A publish never changes the switch of a book it already knows. For new
books, `sync --new-book-audio on|off` MUST default to `on`. The book's own
`[speech]` declaration takes precedence: `generation = "all"` starts it on and
`generation = "on_demand"` starts it off. A book added as off MUST stay out of
the startup and daily queues. `--no-audio` only suppresses queueing during sync.
An import takes the books that are
on from its command line, and all others are off. An installed reader without the
switch knows it as `generation` of the book: that is what the server answers, and
what sets the switch when it is stored for the whole book.

- Verified-by: `test:src/store/jobs.rs::a_book_that_is_off_gets_no_work_and_keeps_its_audio`
- Verified-by: `test:src/store/jobs.rs::the_last_choice_decides_however_the_requests_arrive`
- Verified-by: `test:src/http/manifest_tests.rs::the_audio_of_a_book_is_switched`
- Verified-by: `test:src/sync/run.rs::a_declared_voice_makes_the_audio_of_its_book_again`
- Verified-by: `test:src/sync/run.rs::new_book_audio_defaults_to_on`
- Verified-by: `test:src/sync/run.rs::new_book_audio_only_sets_the_initial_switch`
- Verified-by: `test:src/store/transfer.rs::an_import_writes_scripts_voices_switches_and_packs`

### req-sp0012: The switch in the reader

The contents of a book and the playback sheet MUST tell whether audio is made for
the shown edition and offer the switch: "Make audio" with the number of chapters,
the progress while it is made, "Stop making audio", and "Try again" for chapters
that could not be made. Chapters in which nothing is spoken (`silent` in
`/api/speech/<slug>`) do not count. A book without voice settings names no voices;
its chapters then have a `status` of their own. The contents say nothing once all is made.
Neither offers anything for a server that has no switch, or that cannot make audio
(`speech_engine: false`).

A tap shows at once and waits in the queue of reading progress
([connectivity](connectivity.md)) until the server has it; until then the reader
says that audio is requested. The book is asked about only while its switch is on
screen: every ten seconds while audio is made, and when a chapter is announced.
The setting `generation` is offered only for a server without the switch.

- Verified-by: `test:web/src/audio/book-audio.test.ts::the switch tells what is made of the shown edition, and what can be done`
- Verified-by: `test:web/src/audio/book-audio.test.ts::a book that names no voices tells how far each chapter is`
- Verified-by: `test:web/src/audio/book-audio.test.ts::a tap without a network shows at once, and reaches the server later`
- Verified-by: `test:web/src/playback/speech-form.test.ts::a server with a switch for each book is not told the old setting`
- Verified-by: `test:src/http/manifest_tests.rs::the_audio_of_a_book_is_switched`

### req-sp0011: Narration scripts

A publish MUST write what a chapter says as a script: `{"v": 1, "texts": [...]}`
in `scripts/`, named by the BLAKE3 hash of its bytes, one text for each clip in
the order of the marks, with the narration of tables and diagrams in place. The
hash in the chapter's row is the identity of its narration, and a worker reads
nothing else. A chapter in which nothing is spoken has none.

An edit that changes nothing spoken keeps the audio of the chapter, its voices and
its running job. An edited sidecar changes only the script: the old recording
plays until the new one is made. A sidecar that cannot be read leaves the scripts
of its unchanged chapters as they are. The voice settings, pronunciations
included, belong to the recipe and not to the script. Scripts can be made again
from the corpus; only a publisher deletes those that no chapter names.

- Verified-by: `test:src/store/scripts.rs::a_script_is_named_by_what_is_said`
- Verified-by: `test:src/store/jobs.rs::an_edit_ends_the_work_only_when_it_changes_what_is_said`
- Verified-by: `test:src/store/jobs.rs::variants_keep_their_objects_and_go_with_their_script`
- Verified-by: `test:src/store/jobs.rs::a_chapter_that_says_nothing_has_no_job`
- Verified-by: `test:src/store/publish.rs::new_text_drops_audio_and_a_new_rendering_keeps_it`
- Verified-by: `test:src/sync/run.rs::an_edited_sidecar_changes_the_script_and_not_the_text`

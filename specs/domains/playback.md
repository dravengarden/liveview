---
type: living_spec
status: current
description: Device-owned transport, resume reconciliation, native lifecycle and bounded book audio preloading.
---

# Playback

### req-py0001: Device owns transport

Each device MUST own play, pause, seek and chapter advancement. Cross-device progress is a resume hint, not a live mutual-exclusion protocol. Startup may adopt a newer server position but must not interrupt active local native playback.

### req-py0002: Resume identity

Resume hints MUST match the selected voice and timing identity. Corrupt or partial server blobs are ignored; the same chapter only adopts a server position ahead by more than the reconciliation margin.

- Verified-by: `test:web/src/audio/resume.test.ts::server blobs that are corrupt or partial parse to null`
- Verified-by: `test:web/src/audio/resume.test.ts::the same chapter adopts only when the server leads by more than the margin`
- Verified-by: `test:web/src/audio/resume.test.ts::a position for another voice or mark set is not a server position`

### req-py0003: Native queue identity

Build the queue from the selected rendition, language and voice, retaining hash, timing identity, integrity bytes and resume point together. For chapters without voice choices, use chapter readiness and the canonical media index, or the chapter audio URL on an online index miss. A ready voice with audio but no timings plays without highlighting. An unready selected voice leaves a hole rather than silently skipping chapters or borrowing another voice.

- Verified-by: `test:web/src/audio/native-queue.test.ts::native queue resolves each chapter's voice, hash, timing identity, and integrity bytes together`
- Verified-by: `test:web/src/audio/native-queue.test.ts::explicit chapter policy wins; unready selected voices leave a hole without skipping chapters`
- Verified-by: `test:web/src/audio/native-queue.test.ts::ready chapters without voice choices queue their default audio in both renditions`
- Verified-by: `test:web/src/audio/native-queue.test.ts::published recording bundles and ready untimed voices keep their own audio`
- Verified-by: `test:web/src/audio/native-queue.test.ts::resume hints are resolved for the selected voice and timing identity`

### req-py0004: Native event ownership

Native queue state MUST prevent stale clocks and duplicate advancement; after page reload restore the native current chapter against the matching local spine. A seek is a baseline, not proof of advancing playback.

- Verified-by: `test:web/src/audio/native-queue.test.ts::native event ownership prevents stale clocks and duplicate advancement`
- Verified-by: `test:web/src/audio/native-queue.test.ts::page reload uses the native current chapter with this device's matching spine`
- Verified-by: `test:web/src/audio/native-playback-truth.test.ts::a resume seek is a baseline, not playback proof`
- Verified-by: `test:web/src/audio/native-playback-truth.test.ts::native playback requires advancing media time`

### req-py0005: Background playback

The iOS native AVPlayer and remote command center MUST own background and lock-screen transport; page reload does not own or stop that session. Browser playback cannot promise the same background lifecycle. Before starting a resolved queue, send up to 32 following chapters in two batches of 16, then stage the remaining spine while JavaScript runs (maximum 100,000 entries including the current chapter). While suspended, advance through consecutive staged recordings using the signed-in native stream or downloaded file. At a hole wait for a matching queue update or foreground resolution of that same chapter. Pause and timer expiry cancel automatic advancement. Reconcile completions and current position on return. Validate native lifecycle behavior in Simulator.

- Verified-by: `test:web/src/audio/native-queue.test.ts::the first handoff crosses a batch boundary before yielding`
- Verified-by: `test:web/src/audio/native-queue.test.ts::an offline catalog miss only continues indexed default playback`
- Verified-by: manual:Run the Simulator functional suite and check two background transitions in each rendition.

### req-py0006: Sleep timer belongs to listening session

Arm the saved default once per listen; pause/resume and chapter progression must not rearm it. A temporary Off persists through those transitions but not explicit stop. Native reload restores remaining seconds or live Off; invalid durations cannot arm a timer.

- Verified-by: `test:web/src/audio/sleep-timer.test.ts::the default arms one listen, not each resume or chapter`
- Verified-by: `test:web/src/audio/sleep-timer.test.ts::temporary Off survives resume and chapters but not an explicit stop`
- Verified-by: `test:web/src/audio/sleep-timer.test.ts::native reload preserves a running timer or a live Off choice`
- Verified-by: `test:web/src/audio/sleep-timer.test.ts::corrupt defaults cannot arm unbounded or negative timers`

### req-py0007: Sleep preference is not live timer

Synchronize the default separately from current remaining time. Offline default edits must survive restart and late startup responses must not overwrite newer choices.

- Verified-by: `test:web/src/audio/sleep-default.test.ts::a synced default survives an offline restart without changing the current timer`
- Verified-by: `test:web/src/audio/sleep-default.test.ts::a late startup response cannot overwrite a new local choice or server push`
- Verified-by: `test:web/src/audio/sleep-default.test.ts::an offline edit awaiting delivery wins over the cached server default on restart`

### req-py0008: Listening-priority preload

Default to whole-book preloading with an explicit opt-out. Prioritize current listening intent; re-prioritize on navigation, skip verified files, deduplicate shared identities and allow at most two transfers at once.

- Verified-by: `test:web/src/audio/preload.test.ts::whole-book priority follows listening intent, covers every chapter once`
- Verified-by: `test:web/src/audio/preload.test.ts::two transfers at a time eventually cache the entire book, skipping verified files`
- Verified-by: `test:web/src/audio/preload.test.ts::chapters sharing an audio identity reserve and download that payload once`
- Verified-by: `test:web/src/audio/preload.test.ts::navigation reprioritizes the next free slot; off never submits queued work`
- Verified-by: `test:web/src/audio/preload.test.ts::preload preference defaults to whole book and preserves explicit opt-out`

### req-py0009: Bound and revalidate preload

Reserve in-flight bytes against the audio cap, block transfers if usage is unknown or network policy disallows them, inspect at most 32 files per pass, and back off failing downloads without starving other chapters.

- Verified-by: `test:web/src/audio/preload.test.ts::network policy blocks downloads, then resumes; cap reserves in-flight bytes`
- Verified-by: `test:web/src/audio/preload.test.ts::unknown aggregate usage blocks transfers with backoff instead of bypassing the cap`
- Verified-by: `test:web/src/audio/preload.test.ts::large books inspect at most 32 files per pass and prioritize the current chapter`
- Verified-by: `test:web/src/audio/preload.test.ts::failed downloads back off without starving the remaining chapters`

### req-py0010: Preload timing reconciliation

A changed voice or timing identity MUST invalidate prior readiness. Check physical cache again after foreground invalidation and allow cached audio to repair missing timing even when the audio budget is full.

- Verified-by: `test:web/src/audio/preload.test.ts::foreground invalidation detects lost cache; a changed voice never borrows cached status`
- Verified-by: `test:web/src/audio/preload.test.ts::completion for an old timing identity must be checked again after a snapshot changes`
- Verified-by: `test:web/src/audio/preload.test.ts::cached audio can repair missing timing even when the audio budget is full`

### req-py0011: A kept recording plays

While the selected recording is not on the device, the stored recording of the same chapter and voice MUST play in its place, in the page and in the native queue, and is never replaced by another voice. When the text changed since, it plays without highlighting, because its timings belong to the older text.

- Verified-by: `test:web/src/audio/kept-audio.test.ts::a kept recording stands in for its replacement, never for another voice`
- Verified-by: `test:web/src/audio/kept-audio.test.ts::the queue of the native player names kept files, untimed when the text changed`
- Verified-by: `test:web/src/audio/kept-audio.test.ts::the device knows its kept recording, its voice, and whether its marks still fit`

See [cache retention](cache-retention.md) for payload accounting and [native host](../architecture/native-host.md) for compatibility and known validation differences.

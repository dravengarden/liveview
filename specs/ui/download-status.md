---
type: spec
status: current
description: Separate offline download, playback preparation, scoped sync and update/reconnect feedback.
---

# Download and preparation status

Status surfaces describe different goals; a whole-library progress fraction is not evidence that the open title is ready.

### req-ds0001: Download preferences

Downloads are managed in the offline settings, independently of narration generation. Whole-book audio preload is the default; cellular is allowed unless Wi-Fi-only is selected, for a whole book only on request ([req-cr0015](../domains/cache-retention.md)). Retain explicit strategy and network overrides. Respect storage budget and network policy; resume work when permitted.

- Verified-by: `test:web/src/replica/replica.test.ts::download defaults allow cellular and preserve stored strategy and network overrides`
- Verified-by: `test:web/src/audio/preload.test.ts::network policy blocks downloads, then resumes; cap reserves in-flight bytes`
- Verified-by: `test:web/src/audio/preload.test.ts::preload preference defaults to whole book and preserves explicit opt-out`

### req-ds0002: Download feedback

Show used storage against cap, completed audio counts when known, and a Wi-Fi wait when policy blocks the transfer. Only treat actual positive measured byte growth as active downloading, rather than displaying an idle zero-speed download. Preparation/download work is not dependent on keeping settings open.

### req-ds0003: Preparation stages

When there is no usable timeline, show real preparation stage and elapsed waiting time, not a fabricated completion percentage or countdown. Pause the waiting clock when hidden or inactive. A known timeline remains stable during ordinary buffering.

- Verified-by: `test:web/src/audio/speech.test.ts::preparation exposes server stages, survives a disconnect, and never resubmits while polling`
- Verified-by: `test:web/src/nativeAudioRecovery.test.ts::buffering with a known timeline keeps the scrubber in place`

### req-ds0004: Preparation failure

Do not let an obsolete chapter job overwrite current readiness. A failed job exits preparation and offers retry; offline media failures explain unavailable audio.

- Verified-by: `test:web/src/audio/speech.test.ts::a cancelled chapter cannot report readiness or overwrite the next chapter's preparation`
- Verified-by: `test:web/src/audio/speech.test.ts::a failed server job exits preparation with a retryable error`

### req-ds0005: Scoped generation indicator

In the reader, show a determinate done/total narration-generation strip only while the active book has pending work. On the shelf, use an indeterminate ambient cue while global generation is pending, without a count or percentage. Routine prefetch alone does not open the strip.

### req-ds0006: Sync details

The expandable sync sheet lists per-book generation counts, failures and prefetch activity. Hide the collapsed strip while a detent sheet is open and when the spatial Contents rail owns the edge. Compact placement uses the bottom dock status slot; desktop placement uses the first line of the content column, under the header and beside the contents or folder rail, and MUST NOT cover the header's controls.

- Verified-by: `test:web/src/sync/sync.test.tsx::on a desktop the sync strip starts under the header, not over its buttons`
- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`

### req-ds0007: Connectivity and update feedback

Connection loss/recovery feedback is distinct from the explicit reader update action. The reconnect component binds the connection store; the update pill sits above the current dock, offers retry on failure and does not force a reload during downloads or playback. Native binary release prompts are separate from reader updates.

- Verified-by: `test:web/src/pwa.test.ts::updates never force a reload from the shelf while downloads or playback are active`
- Verified-by: `test:web/src/pwa.test.ts::install waits for complete shell and an explicit update tap`
- Verified-by: `test:web/src/connectivity.test.ts::the shell's NWPathMonitor events drive every offline reader in one step`

### req-ds0008: Offline chapter availability

Keep offline content usable independently of reconnect and update status; a missing offline chapter must not redirect the reader to another chapter.

- Verified-by: `test:web/src/reader/chapter.test.ts::offline or transient failures never redirect`

### req-ds0009: Downloads that need the reader

The downloads settings MUST say when downloads stopped because the device is full, and when some failed and wait, each with a way to try again now. They show how much audio only this device still has, with a way to delete it after a confirmation. A notice that stays until it is closed says that the system deleted the downloads.

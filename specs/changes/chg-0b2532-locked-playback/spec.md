# Continue native playback across ready chapters

## Goal

Let AVPlayer advance while the web view is suspended.

## Delta

### MODIFIED req-py0003 @ sha256:b67e3faa8065: Native queue identity

Build the queue from the selected rendition, language and voice, retaining hash, timing identity, integrity bytes and resume point together. For chapters without voice choices, use chapter readiness and the canonical media index, or the chapter audio URL on an online index miss. A ready voice with audio but no timings plays without highlighting. An unready selected voice leaves a hole rather than silently skipping chapters or borrowing another voice.

- Verified-by: `test:web/src/audio/native-queue.test.ts::native queue resolves each chapter's voice, hash, timing identity, and integrity bytes together`
- Verified-by: `test:web/src/audio/native-queue.test.ts::explicit chapter policy wins; unready selected voices leave a hole without skipping chapters`
- Verified-by: `test:web/src/audio/native-queue.test.ts::ready chapters without voice choices queue their default audio in both renditions`
- Verified-by: `test:web/src/audio/native-queue.test.ts::published recording bundles and ready untimed voices keep their own audio`
- Verified-by: `test:web/src/audio/native-queue.test.ts::resume hints are resolved for the selected voice and timing identity`

### MODIFIED req-py0005 @ sha256:50e3316af94e: Background playback

The iOS native AVPlayer and remote command center MUST own background and lock-screen transport; page reload does not own or stop that session. Browser playback cannot promise the same background lifecycle. Before starting a resolved queue, send up to 32 following chapters in two batches of 16, then stage the remaining spine while JavaScript runs (maximum 100,000 entries including the current chapter). While suspended, advance through consecutive staged recordings using the signed-in native stream or downloaded file. At a hole wait for a matching queue update or foreground resolution of that same chapter. Pause and timer expiry cancel automatic advancement. Reconcile completions and current position on return. Validate native lifecycle behavior in Simulator.

- Verified-by: `test:web/src/audio/native-queue.test.ts::the first handoff crosses a batch boundary before yielding`
- Verified-by: `test:web/src/audio/native-queue.test.ts::an offline catalog miss only continues indexed default playback`
- Verified-by: manual:Run the Simulator functional suite and check two background transitions in each rendition.

## Verification

- Verified-by: check:verify

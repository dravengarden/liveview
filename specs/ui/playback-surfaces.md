---
type: spec
status: current
description: Stationary now-playing row, shared transport, read-along and playback sheet.
---

# Playback surfaces

Playback surfaces consume the root audio player state. See [stationary now-playing decision](../decisions/adr-0009-stationary-now-playing-row.md).

### req-ps0001: Stationary now-playing row

When a session is playing or buffering away from its own transport, show a stationary accessory row, not a floating puck. Hide it while paused or on a surface representing the playing session. Show chapter and book labels, cover, progress filament, jump-to-current, play/pause and playback controls.

- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`

### req-ps0002: Bottom edge ownership

A single opaque bottom dock stacks status strip, accessory and bar in normal flow. Portal the transport or now-playing row into the accessory slot. Publish measured occlusion as `--lv-dock-h` including keyboard lift for local content; the root `--lv-dock-max-h` tracks the tallest laid-out dock for external overlays.

### req-ps0003: Shared transport

Audiobook and text read-aloud share transport controls: play/pause, previous/next chapter, skip ±15 seconds and follow where available. Compact in-place transport keeps speed, sleep and scrubber in the sheet; adapt the full transport to its available width. Scrubbing previews locally and seeks once on commit.

- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`
- Verified-by: `test:web/src/playback/surfaces.test.tsx::scrubbing previews locally and seeks once, when it is released`

### req-ps0004: Playback sheet

The shared sheet provides full transport, speed, sleep and speech controls and a jump action when away from the playing chapter. Explicit stop requires confirmation; closing clears pending confirmation. Use the same session regardless of opening surface.

### req-ps0005: Clock subscriptions

Only a shown now-playing row or open playback sheet subscribes to the time clock; the audiobook sentence list must not re-render on every tick.

- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`
- Verified-by: `test:web/src/playback/surfaces.test.tsx::only a shown now-playing row follows the clock`
- Verified-by: `test:web/src/playback/surfaces.test.tsx::only an open playback sheet follows the clock`
- Verified-by: `test:web/src/playback/surfaces.test.tsx::the sentences do not render on a clock tick, and only two change per sentence`

### req-ps0006: Read-along ownership

Read-along resources bind to the playing chapter and rendition. The reader follows engine advancement only while synchronized, including text read-aloud, without reloading the engine back to the chapter it just advanced from.

- Verified-by: `test:web/src/readAlongRecovery.test.ts::read-along resources are bound to the playing chapter rendition`
- Verified-by: `test:web/src/reader/readAlong.test.ts::the reader follows the engine only while it was in sync`
- Verified-by: `test:web/src/reader/readAlong.test.ts::another book or rendition clears the sync`
- Verified-by: `test:web/src/reader/readAlong.test.ts::text read-aloud carries the reader into the next chapter`
- Verified-by: `test:web/src/reader/readAlong.test.ts::following the engine does not trigger a reload back`

### req-ps0007: In-place follow

Anchor in-place narration to the rendered block and sentence (see [reader navigation](reader-navigation.md)). Rebuild the located map after changed units, detached nodes or a new DOM generation. While playing, advance the current sentence tint with elapsed mark time; preserve a paused position cue. User scroll suspends paint and disables follow; explicitly re-enable follow to recenter. Follow scroll moves only the reader vertical axis.

- Verified-by: `test:web/src/readAlongRecovery.test.ts::the located map is rebuilt for new units, detached nodes, and a new DOM generation`
- Verified-by: `test:web/src/scrollWithin.test.ts::following a sentence in a translated reader only scrolls its own vertical axis`

### req-ps0008: Intentional seeking

In-place read-aloud seeks on a prose tap while playing, but not on a paused ordinary tap. A deliberate paused long press selects the paragraph; movement or early release cancels it. Leave links and images to normal reader handlers.

### req-ps0009: Known timeline

Keep the known timeline visible during playback or seek buffering; use the transport loading indication rather than replacing the scrubber with preparation.

- Verified-by: `test:web/src/nativeAudioRecovery.test.ts::buffering with a known timeline keeps the scrubber in place`
- Verified-by: `test:web/src/playback/surfaces.test.tsx::a known timeline stays while playback buffers`

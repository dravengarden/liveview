---
type: living_spec
status: current
description: Stable local document origin, thin native v1 interface and backward-compatible deployment integration.
---

# Native host

### req-nh0001: Stable origin and protocol

The bundled native reader MUST stay at lvsync://localhost; this is both the persistence origin and thin host API origin. Host protocol v1 is independent of the replica manifest protocol.

- Verified-by: `test:web/src/native-host.test.ts::host protocol is frozen at v1 on lvsync://localhost`

### req-nh0002: Thin scheme routes

The v1 host exposes /host-info, /origins and /appshell/current, /appshell/has, /appshell/putFromUrl, /appshell/activate. App paths resolve overlay bytes or embedded assets. Retired native content-store routes MUST remain absent.

- Verified-by: `test:app/src-tauri/src/host.rs::origins_and_host_info_reject_retired_legacy_routes`
- Verified-by: `test:app/src-tauri/src/host.rs::app_rel_aliases_resolve_to_index`

### req-nh0003: Retired storage migration

On host startup remove retired SQLite/store artifacts while preserving native audio files. Content and retention decisions belong to TypeScript; do not restore lv-sync or the former native replica.

- Verified-by: `test:app/src-tauri/src/host.rs::host_boot_deletes_retired_store_files_and_keeps_audio`
- Verified-by: `test:web/src/native-host.test.ts::legacy audio store kinds are not protocol v1 media or cache`

### req-nh0004: Stable media bridge

Preserve v1 media messages load, play, pause, stop, state, seek, rate and widgetSnapshot; preserve cacheFromUrl, cacheHas, cacheDelete, cacheCount and setAllowsCellular. Navigation uses push, pop, ready via its own handler. Keep existing message shapes.

- Verified-by: `test:web/src/native-host.test.ts::protocol v1 allow-lists reject LiveView-store kinds`
- Verified-by: `test:web/src/native-host.test.ts::existing native call sites keep protocol v1 wire shapes`

### req-nh0005: Additive capabilities

New calls MUST feature-detect optional native capabilities and degrade safely when absent. Queue commands require the additive snapshot capability; cache accounting distinguishes absent files from unavailable replies.

Sign-in uses its own additive handler, `lvNativeSession` with read, store, clear and signIn, and an `Authorization` header on `/appshell/putFromUrl`; see [Sign-in](sign-in.md).

- Verified-by: `test:web/src/native-host.test.ts::future wrappers exist and no-op when native APIs are absent`
- Verified-by: `test:web/src/native-host.test.ts::cache accounting distinguishes an absent payload from a missing or invalid host reply`
- Verified-by: `test:web/src/native-audio.test.ts::queue commands require the additive snapshot capability; legacy state probes stay compatible`

### req-nh0006: Remote origin authority

The installed host baked LIVEVIEW_REMOTE_ORIGINS is deployment authority when /origins is supported. Web selection MUST not add unrelated OTA build fallbacks to that list. Older shells without the bridge retain configured fallback and last working endpoint.

- Verified-by: `test:web/src/apiBase.test.ts::native deployments exclude an OTA bundle's unrelated fallback server`
- Verified-by: `test:web/src/apiBase.test.ts::older installed shells preserve their working endpoint across OTA updates`
- Verified-by: `test:web/src/apiBase.test.ts::older shells without the origins bridge retain configured fallbacks`

### req-nh0007: Remote API alignment

Native API requests and WebSocket connections MUST use the selected remote; browser requests remain same-origin. Native builds need reachable configured server origins, not local loopback defaults. The server permits the local scheme origin for CORS.

- Verified-by: `test:web/src/webSocketUrl.test.ts::native WebSocket uses the selected HTTP backend`
- Verified-by: `test:web/src/webSocketUrl.test.ts::browser WebSocket remains same-origin`

### req-nh0008: Overlay requests are path-only

The overlay host accepts paths rather than caller-selected remote URLs for putFromUrl; the host downloads against its baked origins. Index writes require a version. Optional integrity byte counts on audio requests preserve the v1 call shape.

- Verified-by: `test:app/src-tauri/src/host.rs::put_from_url_is_path_only_and_ignores_u`
- Verified-by: `test:web/src/native-host.test.ts::putFromUrl is path-only and never sends u=`
- Verified-by: `test:web/src/native-host.test.ts::cacheFromUrl forwards optional integrity bytes additively`

### req-nh0009: Taps on the status bar

iOS keeps a tap on the status bar for itself and asks a scroll view that has `scrollsToTop` and is not at its top. The shell MUST have exactly one: an empty one behind the page, always one point away from its top. The web view's own scroll view never leaves its top and has the property off; WebKit turns it off for the scroll views of elements. The shell scrolls nothing. It passes each tap on as the window event `lv-status-bar-tap`, without data, and the page decides (req-rn0012).

The event is additive: a page that does not know it ignores it, and a page in an older shell never gets it.

- Verified-by: `test:web/src/reader/status-bar-scroll.test.ts::a tap on the status bar scrolls the page in front to its top, and no other`

The native half is verified in the real app by `status_bar` of the [iOS Simulator gate](../../tools/ios-gate/README.md).

## Known Implementation Deviations

- S02 — [NativeAudioController.swift](../../app/src-tauri/gen/apple/Sources/liveview-app/NativeAudioController.swift) checks nonempty cache files against expected byte size when available, both on publish and on reuse, rather than visibly recomputing the audio BLAKE3 identity. The [PWA worker](../../web/src/replica/pwa-audio-worker.ts) verifies newly cached bodies with BLAKE3. Equal length does not establish equal content. This integrity difference is a suspected defect, not a normative native validation rule.

See [thin host ADR](../decisions/adr-0005-thin-native-host-idb-replica.md) and [app updates](app-updates.md).

---
type: living_spec
status: current
description: Native OTA overlay activation, compatible shell releases and browser service-worker lifecycle.
---

# App updates

### req-av0001: Release boundary

Ordinary reader changes MUST ship through the server-hosted app bundle independently of native releases. Changes to native binary, entitlements, extensions, embedded native assets or baked origins require native release validation. Installed host compatibility governs OTA.

### req-av0002: TypeScript owns update policy

Native OTA checks MUST be single-flight, probe /app-dist/manifest.json with the current version as ETag, skip unchanged manifests and debug embedded hosts, reuse existing hashed files and stage the versioned index through path-only host puts.

- Verified-by: `test:web/src/otaUpdater.test.ts::runOtaCheck uses path-only putFromUrl and reloads lvsync://localhost/app`
- Verified-by: `test:app/src-tauri/src/host.rs::hashed_put_skips_when_dest_exists_index_always_writes`

### req-av0003: Re-probe before activation

After staging the index, MUST re-probe the manifest and activate only if the version is unchanged. This protects old installed hosts that lack index-version checks; newer hosts also reject a mismatched index.

- Verified-by: `test:web/src/otaUpdater.test.ts::runOtaCheck does not activate when a deploy lands during the download`
- Verified-by: `test:app/src-tauri/src/host.rs::index_put_rejects_an_index_from_another_deploy`

### req-av0004: Commit complete overlay

The host MUST refuse activation without the index and all listed assets; atomically write current last. Failed staging must not switch the active version.

- Verified-by: `test:app/src-tauri/src/host.rs::activate_refuses_incomplete_set_then_flips_current_last`
- Verified-by: `test:app/src-tauri/src/host.rs::write_file_replaces_atomically_without_leftovers`

### req-av0005: Native cache retention

Keep up to three activated overlay roots and the union of their listed assets. Empty asset lists from older callers must not cause file pruning. Embedded upgrades retire stale overlays; index documents are not immutable hashed assets.

- Verified-by: `test:app/src-tauri/src/host.rs::activate_empty_assets_does_not_prune_just_fetched_files`
- Verified-by: `test:app/src-tauri/src/host.rs::shell_upgrade_retires_a_stale_ota_overlay_once`
- Verified-by: `test:app/src-tauri/src/host.rs::only_content_hashed_app_assets_are_immutable`

### req-av0006: Native reload and recovery

After successful activation replace the document URL with a versioned local app URL preserving reader state. Check on foreground, pageshow, focus, online, periodic visible probe and server AppVersion push. Native playback survives page replacement.

- Verified-by: `test:web/src/otaUpdater.test.ts::OTA reload URL cache-busts the WebView while preserving reader state`
- Verified-by: `test:web/src/otaUpdater.test.ts::OTA updater retries across every iOS foreground recovery surface`

### req-av0007: No native service worker

Bundled native WKWebView MUST use the host overlay rather than register a service worker. Service-worker registration is for production non-bundled browser delivery; it must not become a second native update controller.

### req-av0008: Atomic PWA shell installation

Precache the complete versioned shell with bounded requests before activating; reject HTML fallbacks for expected assets and leave the old shell intact on failure. Navigation must use the installed index rather than independently refreshing it.

- Verified-by: `test:web/src/pwa.test.ts::shell installation bounds requests and a failed install leaves the old shell intact`
- Verified-by: `test:web/src/pwa.test.ts::an HTTP 200 HTML fallback cannot replace a working offline shell`
- Verified-by: `test:web/src/pwa.test.ts::offline navigation uses only its installed index, with no mixed-version revalidation`

### req-av0009: Explicit browser update

A waiting PWA update MUST require user action, not force reload during downloads or playback. Foreground checks discover updates; user activation waits for controller change before reload.

- Verified-by: `test:web/src/pwa.test.ts::updates never force a reload from the shelf while downloads or playback are active`
- Verified-by: `test:web/src/pwa.test.ts::install waits for complete shell and an explicit update tap`

### req-av0010: Preserve payload caches

PWA activation prunes obsolete versioned shell/runtime caches without clearing shared audio/content or unrelated caches. Foreign origin requests and writes bypass the service worker.

- Verified-by: `test:web/src/pwa.test.ts::activation preserves audio, content and unrelated origin caches`
- Verified-by: `test:web/src/pwa.test.ts::foreign origins and writes bypass LiveView's service worker`

See [OTA decision](../decisions/adr-0006-typescript-owned-ota-and-no-native-sw.md). Overlay retention is for reader assets, not server content snapshots. There is no automatic rollback action in the current updater; retaining recent roots does not itself establish rollback behavior.

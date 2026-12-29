# Contributor Guide

## Toolchain

- Use Bun for JavaScript and TypeScript work.
- The pinned Nix development shell owns Rust, Bun, and native build tools.
  Run project commands from the repository root through it, for example
  `nix develop -c just verify`; do not probe host tools first.
- Keep Rust, Bun, and native dependency lockfiles checked in.
- Write code, comments, documentation, and commit messages in English.

## Common commands

```bash
just dev              # start the web and server development processes
just build            # build the embedded release binary
just check            # formatting, linting, and type checks
just stories-dev      # component stories (development only)
just test             # Rust, native-host, and web tests
just stories          # build and render every component story in Chromium
just verify           # the complete local quality gate
nix build             # reproducible package build
```

The native dependency graph can be checked without an Apple toolchain with
`just native-metadata`. Simulator and device validation still require Xcode.

## Project boundaries

- `src/` owns the server, CLI, content checking, and embedded reader delivery.
- `web/` owns the React reader, PWA, and the TypeScript IDB replica (`web/src/replica/`).
- `renderer/` owns the Markdown renderer, a package that imports nothing else from
  here; see [its README](renderer/README.md) and run `just renderer-check`.
- `app/` owns the native shell, thin `lvsync://localhost` host, and platform integration.
- `tools/` contains deterministic repository utilities.

The server reads deployed content from its store directory: a SQLite file and
plain object files. SQL lives in `src/store/sql/` and must also run on Cloudflare
D1. The TypeScript IDB replica is the content store; `lvsync://localhost`
remains the document origin and thin host scheme. Native refreshes overlay
bytes from a configured LiveView server. Do not reintroduce `lv-sync/` or
`plugins/lvsync/` as a content store.

`just stories` takes Chromium from the development shell; do not install a browser.

Before changing `web/src/`, read
[specs/architecture/web-modules.md](specs/architecture/web-modules.md): the
layers, how state reaches a component, and who owns each file. A component names
its layer (`.view.tsx`, `.frame.tsx`, `.connector.tsx`); `web/unlayered.json`
records the two that have none, and why.
Before writing TypeScript, read [specs/architecture/typescript.md](specs/architecture/typescript.md).

## Development rules

- Run `just verify` before committing.
- Preserve unrelated working-tree changes.
- Add tests for protocol, parser, cache, and synchronization behavior changes.
- Keep protocol additions backward compatible and bump the protocol version
  before making an incompatible change.
- Never commit credentials, deployment hostnames, private addresses, or
  environment-specific operational instructions.
- Keep generated build output out of Git.

## Living Specs

- Start at [specs/README.md](specs/README.md) for contract ownership.
- Run `just spec-check` as part of the verification gate.
- Evolve Living Specs and decision records instead of adding dated plan or design
  documents under `docs/`; preserve historical evidence and operational guidance.

## Content and UI behavior

- Treat [docs/core-requirements.md](docs/core-requirements.md) as a product gate.
  A functionally correct feature is incomplete if it regresses scrolling,
  transitions, sheets, or playback responsiveness under background work.
- Follow `docs/design-system.md` for brand, material, responsive, and motion
  decisions. Keep identity tokens in `web/src/brand.ts`; do not fork logo geometry
  or palette values inside components.
- Never add `backdrop-filter`, CSS `filter`, or blend modes to scrolling shelf
  content or fixed chrome that overlaps it. Preserve the scroll-material test.
- The checker and renderer should accept the same content formats.
- Mermaid diagrams are rendered for the active light or dark theme; do not
  apply image inversion to theme-native diagrams.
- Each device owns its playback state. Cross-device progress is a resume hint,
  not a live mutual-exclusion mechanism.
- Covers and backdrops are first-class content-addressed Merkle DAG resources.
  Keep their blob hashes in the deploy root and enumerate both in `/api/dag` so
  the TypeScript replica (native host + PWA) can verify, sync, retain,
  garbage-collect, and serve them offline.
  Do not regress artwork to a URL-keyed side cache.
- Background audio and lock-screen controls are native-shell capabilities; do
  not assume a browser PWA can provide the same lifecycle guarantees on iOS.
- Keep remote-origin selection aligned between `web/src/apiBase.ts` and
  the native host's baked `LIVEVIEW_REMOTE_ORIGINS`. Simulator and device
  builds must not rely on `http://127.0.0.1:4160` — that address is the
  local guest/host loopback, not the build or deployment host. The server always CORS-allows
  `lvsync://localhost` so TypeScript `fetch` of `/api` works from WKWebView.
- Treat manifest `tags` as author-owned, lowercase search keywords. Keep them
  precise and portable. A `facet.value` tag opts into a dynamically derived
  facet; unnamespaced values remain ordinary Tags. Never add a built-in subject
  vocabulary, alias map, collection inference, or preferred collection order to
  LiveView. Keep Rust and web derivation tests aligned, and keep book tags in the
  catalog Merkle identity.

## Native shell

The Tauri app has a separate, tracked Cargo lockfile. `time` is pinned for
compatibility with the current Tauri dependency graph. The Mac/iOS Simulator is
the authoritative native UI and background-audio validation target.

Treat the native shell as a stable compatibility layer, not as the ordinary
reader release channel:

- Ship reader UI, TypeScript behavior, themes, and other ordinary web features
  through the server-hosted app-bundle OTA path. These changes must not require
  an App Store / TestFlight release or app reinstall.
- Publish a new TestFlight / App Store build only when the native binary, entitlement, extension,
  icon, embedded native asset, baked origin, or other native configuration
  changes.
- Keep the native host interface backward compatible with installed shells.
  Prefer additive commands and fields, preserve existing command semantics, and
  require TypeScript callers to feature-detect new capabilities and degrade
  safely on older shells.
- Never make a routine web deployment depend on a newly released native
  interface. If an incompatible native change is unavoidable, version it,
  provide an explicit migration and compatibility window, and treat it as a
  separately validated native release.

Use the repo-local `ios-sim-dev` skill for simulator builds, WKWebView
inspection, selector-driven interaction, screenshots, and light/dark visual
verification. Physical-device signing credentials, distribution channels, and
release manifests are deployment-owned and must not be embedded in this
repository.

# Living Specs

This is the navigation map for LiveView's living contracts and architectural
decisions. Production areas enforce `requireSpec: true` through
[`vasco-spec.ts`](vasco-spec.ts). These Living Specs are the normative contracts;
existing [documentation](../docs/INDEX.md) provides complementary guidance and
historical context.

Run `nix develop -c just spec-check` to validate the specification and documentation graphs.

<!-- vasco:auto-index:start -->

## specs/architecture

- [App updates](architecture/app-updates.md) — Native OTA overlay activation, compatible shell releases and browser service-worker lifecycle.
- [Content replica](architecture/content-replica.md) — Content identity, manifest ingestion and offline resolution for browser and native readers.
- [Native host](architecture/native-host.md) — Stable local document origin, thin native v1 interface and backward-compatible deployment integration.
- [Server and storage](architecture/server-storage.md) — Server delivery, persistence, preview, and HTTP request policy.
- [Sign-in](architecture/sign-in.md) — Optional sign-in with a Cardea v4 issuer, sessions, route access, and the credentials of each client.
- [TypeScript](architecture/typescript.md) — How reader TypeScript expresses failures, parsing, dependencies, resources and time, with Effect as the default and its limits.
- [Web modules](architecture/web-modules.md) — Layers, composition, state bridging, playback commands and stories for the web reader sources.

## specs/decisions

- [ADR 0001: Manifest root and content epoch](decisions/adr-0001-manifest-root-epoch-token.md) — Separate stable deploy identity from live manifest invalidation.
- [ADR 0002: Durable speech workers](decisions/adr-0002-durable-speech-workers.md) — Generate audio through durable background queues rather than blocking publication.
- [ADR 0003: Closed Interactive View grammar](decisions/adr-0003-closed-interactive-view-grammar.md) — Own a finite reactive chart grammar and renderer instead of embedding Vega-Lite.
- [ADR 0004: Schema validity versus editorial policy](decisions/adr-0004-schema-validity-vs-editorial-policy.md) — Preserve portable manifest validity while keeping editorial quality a separate concern.
- [ADR: Thin native host and IndexedDB replica](decisions/adr-0005-thin-native-host-idb-replica.md) — Decision to retire the native content replica while keeping a stable document origin.
- [ADR: TypeScript-owned OTA and no native service worker](decisions/adr-0006-typescript-owned-ota-and-no-native-sw.md) — Decision to separate native app-bundle updates from browser service-worker lifecycle.
- [ADR: Retention-bounded offline availability](decisions/adr-0007-retention-bounded-offline-availability.md) — Decision to make offline availability depend on retained payloads and a shared retention policy.
- [ADR: Current-reference GC without snapshot rollback](decisions/adr-0008-current-reference-gc-without-snapshot-rollback.md) — Decision to collect aged unreferenced server blobs rather than retain historical deployment snapshots.
- [ADR 0009: Stationary now-playing row](decisions/adr-0009-stationary-now-playing-row.md) — Replace the floating now-playing puck with a dock accessory row.
- [ADR 0010: Directory-first global discovery](decisions/adr-0010-directory-first-global-discovery.md) — Pair directory-first browsing with global search and author-owned facets.
- [ADR 0011: Scroll-safe static materials](decisions/adr-0011-scroll-safe-static-materials.md) — Keep scrolling shelf content and overlapping chrome free of live filters and blend modes.
- [ADR 0012: Optional sign-in with Cardea](decisions/adr-0012-optional-cardea-sign-in.md) — Sign in with Cardea v4 inside LiveView, with server-side sessions in a separate SQLite file.
- [ADR 0013: Updates that take nothing away](decisions/adr-0013-updates-that-take-nothing-away.md) — Decision to keep serving stored versions until their replacements are stored, and to bound retries.
- [ADR 0014: SQLite and plain files instead of PostgreSQL and S3](decisions/adr-0014-sqlite-and-plain-files.md) — Decision to keep the server's content and reader state in one SQLite file and plain object files.
- [ADR 0015: Audio by choice](decisions/adr-0015-audio-by-choice.md) — Decision to make audio only for chosen books, from narration scripts, through one queue.

## specs/domains

- [Cache retention](domains/cache-retention.md) — Bounded offline availability, accounting, pinning and eviction across replica payload stores.
- [Connectivity](domains/connectivity.md) — Device and server reachability, stale reads, mutation delivery and reconnect recovery.
- [Content checking](domains/content-checking.md) — Content classification, renderer-aligned validation, and production quality gate.
- [Interactive View](domains/interactive-view.md) — Closed interactive document grammar, semantic checking, and reactive execution.
- [Library organization](domains/library-organization.md) — User-owned directories, atomic revisioned changes, and administrative commands.
- [Playback](domains/playback.md) — Device-owned transport, resume reconciliation, native lifecycle and bounded book audio preloading.
- [Publication](domains/publication.md) — Incremental corpus publication, deploy identity, reconciliation, and garbage collection.
- [Speech and narration](domains/speech-narration.md) — Inherited speech settings, stable narration keys, audio representation, and durable generation.

## specs/ui

- [Download and preparation status](ui/download-status.md) — Separate offline download, playback preparation, scoped sync and update/reconnect feedback.
- [Library discovery](ui/library-discovery.md) — Directory browsing, global search, dynamic facets and bounded shelf rendering.
- [Materials and motion](ui/material-motion.md) — Identity, theme-native diagrams and scroll-safe materials across reader surfaces.
- [Playback surfaces](ui/playback-surfaces.md) — Stationary now-playing row, shared transport, read-along and playback sheet.
- [Product website and verification surfaces](ui/product-website.md) — Standalone site, localized presentation, generated artwork and repository verification entry points.
- [Reader navigation](ui/reader-navigation.md) — Location, chapter loading, Contents and return navigation contracts.

<!-- vasco:auto-index:end -->

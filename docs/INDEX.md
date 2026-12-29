---
type: docs_index
description: LiveView reader, content pipeline, design, and synchronization documentation.
---

# Documentation index

## Scope

LiveView reader, content pipeline, design, and synchronization documentation. The index distinguishes stable contracts, design
material, operational guidance, research evidence, and historical notes.

## Reading order

- [Living Specs](../specs/README.md) — canonical normative contracts and
  architectural decision records (ADRs). Where historical design or plan
  documents differ, the Living Specs and ADRs are authoritative.

- [`core-requirements.md`](core-requirements.md) — Core Requirements

## Documents

### Core documents

- [`core-requirements.md`](core-requirements.md) — Core Requirements
- [`design-system.md`](design-system.md) — canonical broad-page Living Book identity, colour, material, motion, and responsive contracts
- [`home-discovery.md`](home-discovery.md) — Home and library discovery
- [`library-cli.md`](library-cli.md) — Library CLI
- [`offline-first-plan.md`](offline-first-plan.md) — Offline First Plan
- [`offline-first.md`](offline-first.md) — Offline First
- [`offline-rearchitecture.md`](offline-rearchitecture.md) — Offline Rearchitecture (historical for storage ownership; SW-on-iOS rejection and O(1) stats still stand)
- [`ota-optimization.md`](ota-optimization.md) — Ota Optimization
- [`reading-voices.md`](reading-voices.md) — Reading voices: speech inheritance, manifest and API policy, background preparation, and local Kokoro synthesis
- [`sign-in.md`](sign-in.md) — Sign-in with Cardea: registration, configuration, switch-on order, sessions and rollback
- [`store-migration.md`](store-migration.md) — Moving a PostgreSQL and S3 store into the SQLite store, backup, and the way back
- [`pwa.md`](pwa.md) — PWA installation, book audio preloading, cache status, network policy, and native differences

### Design

- [`design/thin-native-idb-replica.md`](design/thin-native-idb-replica.md) — Thin Native IDB Replica (decision record; storage ownership landed in `web/src/replica/` + thin `lvsync://localhost` host)
- [`design/incremental-offline-pipeline.md`](design/incremental-offline-pipeline.md) — Incremental Offline Pipeline
- [`design/interactive-view-authoring.md`](design/interactive-view-authoring.md) — Interactive View Authoring
- [`design/interactive-view.md`](design/interactive-view.md) — Interactive View
- [`design/read-aloud-narration.md`](design/read-aloud-narration.md) — Read Aloud Narration
- [`design/library-search.md`](design/library-search.md) — Library Search (typo tolerance, tie-breaking ranking, highlights, iOS field zoom)
- [`design/refactor-plan.md`](design/refactor-plan.md) — Structural refactor plan (web reader session model, bottom dock, library screen, server layout; phased with gates)

### Website

- [`../website/README.md`](../website/README.md) — Standalone product website, Living Book visual direction, and verification

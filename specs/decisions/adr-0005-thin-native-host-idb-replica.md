---
type: adr
status: accepted
description: Decision to retire the native content replica while keeping a stable document origin.
---

# ADR: Thin native host and IndexedDB replica

## Status

Accepted.

## Context

The former Rust/SQLite replica duplicated content synchronization across native and browser readers. Changing the local document origin would also separate existing web storage and native bridge access.

## Decision

Use the TypeScript IndexedDB replica for content, manifests, retention policy and offline reads on both platforms. Keep lvsync://localhost as the document origin and a thin host for app assets and native integration. Retire lv-sync and legacy native content-store routes; remove retired store files while retaining native audio payloads.

## Consequences

The browser and installed shell share content logic; native audio and platform integration remain native. Host protocol changes must be additive where possible, with feature detection on older installed shells. See [content replica](../architecture/content-replica.md) and [native host](../architecture/native-host.md).

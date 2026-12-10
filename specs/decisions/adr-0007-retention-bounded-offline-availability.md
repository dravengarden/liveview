---
type: adr
status: accepted
description: Decision to make offline availability depend on retained payloads and a shared retention policy.
---

# ADR: Retention-bounded offline availability

## Status

Accepted.

## Context

An entire downloaded library may exceed device quota or user-selected audio budget. Audio bodies have platform-specific playback needs and cannot be treated like ordinary IDB text bodies.

## Decision

Keep DAG metadata, text and eligible artwork in IDB; place audio bodies in native files or browser Cache Storage. TypeScript owns aggregate accounting, pin/LRU policy, download admission and worklists. Retention is bounded by availability, policy, quota and current references rather than promising a permanent offline mirror.

## Consequences

Pinned audio is exempt from cap eviction but not guaranteed available forever. Missing bytes can require network access; browser persistence is best-effort and quota recovery can reduce artwork persistence. See [cache retention](../domains/cache-retention.md) and [playback](../domains/playback.md).

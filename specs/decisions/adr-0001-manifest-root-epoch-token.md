---
type: adr
status: accepted
description: Separate stable deploy identity from live manifest invalidation.
---
# ADR 0001: Manifest root and content epoch

## Context

The publication DAG describes the desired deployed corpus. Audio can be
generated after publication, changing the resources visible to a replica
without changing the source Merkle DAG. Reverted source can also revisit
an earlier deploy hash while serving different generated assets.

## Decision

Keep the source-based deploy root in PostgreSQL and qualify it with a
content epoch for the live manifest token. Every root publication advances
the epoch; serving-state changes such as audio bakes also advance it.
Epoch zero retains the bare root for compatibility. Compare the resulting
token for equality; use it for conditional manifest reads and cache keys.

## Alternatives

Continuously recomputing a Merkle root over live derived resources would
conflate deployment identity and asynchronous serving state, requiring
ancestor updates whenever assets become available. A bare deploy root
would miss those changes.

## Consequences

The live token is not proof of the bytes in any individual blob; resource
hashes provide that identity. Publication reconciliation remains
source-based. All mutations that affect the live manifest need appropriate
epoch invalidation. See [publication](../domains/publication.md) and
`src/store/pg.rs` (manifest_root, set_deploy_root, set_chapter_audio).

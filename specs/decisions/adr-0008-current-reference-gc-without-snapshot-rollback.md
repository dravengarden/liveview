---
type: adr
status: accepted
description: Decision to collect aged unreferenced server blobs rather than retain historical deployment snapshots.
---

# ADR: Current-reference GC without snapshot rollback

## Status

Accepted.

## Context

The deployed corpus and generated speech share content-addressed server blobs. Uploads can precede the referencing row; immediate collection risks deleting in-progress publication. Historical DAG nodes cannot prove that database rows still represent a prior deploy.

## Decision

Collect only assets without current chapter, matching speech variant or book artwork references and with registration timestamp older than the grace cutoff (currently 30 minutes). Register before upload, recheck eligibility under the asset row lock, delete the object then the row. Advance the deploy root after reconciliation and prune superseded Merkle nodes best-effort. Do not promise snapshot rollback from old roots.

## Consequences

A revert is a fresh reconciliation of the desired corpus, not a pointer flip to retained historical state. Grace is measured from last registration, not from the moment a reference disappeared. Stale client manifests can reference bodies no longer on the server; local retained bytes may still be readable until adoption of the new DAG.

Evidence: [GC predicate and transaction](../../src/store/pg.rs), [sync reconciliation](../../src/sync/run.rs), and the tests orphan_gc_spares_recently_registered_blobs and prune_keeps_only_the_live_dag in the former. This does not govern local audio cap or app-shell version retention.

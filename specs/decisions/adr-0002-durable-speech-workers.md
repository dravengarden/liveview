---
type: adr
status: accepted
description: Generate audio through durable background queues rather than blocking publication.
---
# ADR 0002: Durable speech workers

## Context

Synthesis and encoding are expensive, may fail, and may outlive a
publication run. Default audio and optional voice variants need distinct
identities and scheduling without delaying delivery of readable text.

## Decision

Persist default jobs in audio_tasks and optional recipe variants in
speech_audio. Sync reconciles and enqueues default work; server workers
claim, generate and commit asynchronously with bounded slots, progress,
retry/recovery and stale-result guards. Automatic preparation scans
incrementally; interactive requests receive priority. Keep the legacy
single-flight HTTP synthesis fallback for compatibility.

[ADR 0015](adr-0015-audio-by-choice.md) replaces the two tables and the scan with
one queue. The decision to work through a durable queue stands.

## Alternatives

Blocking sync on all speech generation would delay the corpus and couple
deployment success to synthesis-provider availability. A process-local
queue would lose pending state on restart. Replacing default audio with
each optional variant would make the resource identity unstable.

## Consequences

A published chapter may initially have no audio. Consumers must handle
pending and failed jobs. Independent variants require policy validation,
lease management and GC retention of current references. Completion
notifications and manifest invalidation allow clients to discover new
resources. See [speech and narration](../domains/speech-narration.md) and
`src/server/speech_worker.rs`.

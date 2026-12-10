---
type: adr
status: accepted
description: Preserve portable manifest validity while keeping editorial quality a separate concern.
---
# ADR 0004: Schema validity versus editorial policy

## Context

Tags support search and dynamically derived facets. A portable manifest
can describe valid content even when it lacks search metadata. Production
library quality may demand precise author-provided keywords, but that is
not the same as schema validity.

## Decision

Keep tags optional: omitted tags deserialize to an empty vector
(`src/config.rs`). When present, validate and normalize with
`src/tags.rs`: trim, reject malformed or uppercase tags, sort and
deduplicate. The vocabulary is open; a dotted tag opts into a facet,
while unnamespaced tags remain ordinary tags. No subject ontology,
aliasing or collection inference belongs in the portable schema.
Editorial expectations for useful, precise tags are a separate
production content responsibility, not a schema-level mandatory field.

## Alternatives

Requiring tags for all manifests would reject otherwise valid minimal
books. Building a fixed taxonomy or deriving tags from directory
organization would impose a library-specific policy on portable content.

## Consequences

A valid book may be untagged. The production gate currently validates
renderer diagnostics and read-aloud warning budgets, not tag coverage;
editorial coverage is not automatically enforced by it. Tag changes are
part of catalog Merkle identity (see [publication](../domains/publication.md)).
The normalization and discovery semantics are tested by
`src/tags.rs` and `web/src/libraryDiscovery.test.ts`.

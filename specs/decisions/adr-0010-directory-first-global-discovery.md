---
type: adr
status: accepted
description: Pair directory-first browsing with global search and author-owned facets.
---

# ADR 0010: Directory-first global discovery

## Status

Accepted.

## Context

A library may contain unrelated titles and nested directories. A curated
subject classification would impose a vocabulary on authors and conflate
editorial collection names with search metadata. Directory-only search would
make discovery depend on knowing where a title was filed.

## Decision

Keep directory browsing as the idle library surface, with Continue and
unfiled titles at the root. Search globally, even when started from a
directory, and preserve the selected location when leaving discovery.
Derive facets from author-owned catalog tags: `facet.value` opts into a
named facet and plain tags remain in Tags. Do not ship subject vocabularies,
aliases, collection inference or curated collection priorities.

The normative contract is [Library discovery](../ui/library-discovery.md).

## Consequences

Authors control classification; user folder placement is independent and
searchable. Search ranking, filters and counts operate over the relevant
catalog scope rather than just mounted rows. Large libraries need bounded
mounting and efficient facet counting, not a different taxonomy.

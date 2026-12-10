---
type: adr
status: accepted
description: Keep scrolling shelf content and overlapping chrome free of live filters and blend modes.
---

# ADR 0011: Scroll-safe static materials

## Status

Accepted.

## Context

Live backdrop blur requires the compositor to repeatedly sample moving
content beneath chrome. Repeated per-card filters and blend layers also
increase composition work. A visually pleasing idle screenshot is insufficient
if scrolling or transitions become less responsive under background work.

## Decision

Forbid `backdrop-filter`, CSS `filter` and blend modes on scrolling shelf
content and overlapping fixed chrome. Use static theme-aware fills and a
high-opacity text-protection wash on compact artwork instead. Maintain the
scroll-material regression gate.

The normative contract is [Materials and motion](../ui/material-motion.md).

## Consequences

Static chrome obscures moving content without live backdrop sampling.
Artwork can retain a designed appearance without per-frame filters. The
restriction follows overlap and scroll behavior, including responsive
breakpoint changes, rather than component names. It does not require
inverting theme-native diagrams; those are rendered for the active scheme.

---
type: adr
status: accepted
description: Replace the floating now-playing puck with a dock accessory row.
---

# ADR 0009: Stationary now-playing row

## Status

Accepted.

## Context

Playback continues while navigating elsewhere. A floating puck competes with
reading and shelf content and introduces a separate overlapping surface.
The reader already has a transport for the session it represents.

## Decision

Use the current surface's bottom dock for a stationary now-playing accessory.
Show it only for active playing/buffering away from the session's transport.
Offer a direct jump to the playing chapter, play/pause and the shared playback
sheet. A paused session remains a resume hint rather than persistent chrome.

The normative contract is [Playback surfaces](../ui/playback-surfaces.md).

## Consequences

The row shares dock material and occlusion measurements instead of introducing
another floating control. Its time subscription is gated by visibility.
Full playback configuration remains in the shared sheet; the row is not a
second transport or playback owner.

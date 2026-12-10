---
type: adr
status: accepted
description: Decision to separate native app-bundle updates from browser service-worker lifecycle.
---

# ADR: TypeScript-owned OTA and no native service worker

## Status

Accepted.

## Context

A native binary is a stable platform boundary; reader UI changes should not require a reinstall. The server can deploy a different app bundle while an installed host is staging files, and older hosts may not validate the staged index version.

## Decision

TypeScript probes the server manifest, skips existing hashed assets, stages the index, then re-probes before activation. The host moves the current pointer only after validating required files. Bundled WKWebView uses the overlay and does not register a service worker; browser builds use a complete versioned shell and explicit activation.

## Consequences

OTA preserves the document origin and native playback, and must remain compatible with installed shells. Native overlay retention differs from PWA cache retention; content and audio are separate from the UI shell. See [app updates](../architecture/app-updates.md).

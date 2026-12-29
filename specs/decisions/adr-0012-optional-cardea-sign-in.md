---
type: adr
status: accepted
description: Sign in with Cardea v4 inside LiveView, with server-side sessions in a separate SQLite file.
---

# ADR 0012: Optional sign-in with Cardea

## Status

Accepted.

## Context

LiveView had no identity of its own. A public deployment needed an access layer in front of it, which the native app, its audio player, its downloads and its widget could not pass. The owner's applications sign in with Cardea's v4 (enhanced) profile: pushed requests, PKCE, and client assertions with a composite post-quantum signature.

## Decision

- LiveView is a v4 client itself. The protocol is implemented here, because this repository is public and Cardea's crates are not. Cardea's golden vectors check it.
- After sign-in the server issues its own opaque session token and stores only its hash. Sessions can be revoked at once, and no issuer token is kept.
- Sessions live in a SQLite file of their own behind a small trait, in statements that Cloudflare D1 can run.
- The app signs in through the system's browser session and receives a one-time code bound to its own PKCE challenge.
- Every route states who may call it. A test walks the table.

Rejected alternatives: Cardea's standard OIDC issuer, which is meant for other people's software; an access proxy, which the native clients cannot pass; tokens in media URLs, which end up in logs; and a long-lived signed token without storage, which cannot be revoked.

The contract is [Sign-in](../architecture/sign-in.md).

## Consequences

A deployment without configuration is unchanged. One with sign-in depends on Cardea only for new sign-ins; existing sessions go on when it is down. The signing key has no broker copy, so replacing it means registering again. The app needs a native build before a server is switched on.

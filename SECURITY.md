# Security Policy

## Supported versions

LiveView is pre-1.0. Security fixes are applied to the latest revision of the
default branch; older snapshots are not maintained as separate release lines.

## Reporting a vulnerability

Do not disclose a suspected vulnerability in a public issue. Use the
repository's **Security** tab to submit a private vulnerability report. If that
facility is unavailable, contact a maintainer privately through the contact
method published on their GitHub profile.

Include the affected revision, reproduction steps, expected impact, and any
known mitigations. Please avoid accessing data that is not yours or disrupting
a deployment while validating a report.

## Deployment scope

By default LiveView has no sign-in, and anyone who can reach it can read and
change the library. Internet-facing operators must either switch on
[sign-in with Cardea](docs/sign-in.md) behind a TLS proxy, or place LiveView
behind a trusted authentication and TLS boundary. Keep the store
directory readable only by the server's own user in both cases. Exact CORS origins and an
optional proxy-injected bearer token provide defense in depth; they are not a
replacement for either.

With sign-in on:

- Only the accounts named in the configuration can sign in, and all of them have
  the same full access. There is no multi-user authorization.
- The page itself, the sign-in endpoints and `/api/version` stay public. They
  contain no content. Every other route needs a session; the
  [Sign-in spec](specs/architecture/sign-in.md) lists them.
- The signing key and the session file must be readable by the server's user
  only; the server refuses to start otherwise. The session file holds hashes of
  tokens, not tokens.
- Downloaded books stay on a device after it signs out.
- Authored HTML and Interactive View documents run in the reader. Publish only
  content that you trust.

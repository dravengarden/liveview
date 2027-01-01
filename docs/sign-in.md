---
type: reference
description: Register LiveView with Cardea, switch sign-in on and off, and manage sessions.
---

# Sign-in with Cardea

Sign-in is optional. When it is on, only the accounts you list can use the library, and LiveView can stand on a public address behind a TLS proxy. The rules are in the [Sign-in spec](../specs/architecture/sign-in.md).

In the examples, `reader.example.org` is LiveView and `cardea.example.org` is Cardea.

## Before you start

- The reader must be served over HTTPS at one public origin. Session cookies do not work without it.
- The initial registration below uses Cardea v4 (enhanced).
- The app's `LIVEVIEW_REMOTE_ORIGINS` must be HTTPS origins. The app never sends its session over plain HTTP, so a plain LAN or overlay address stops working for it.

## 1. Register

Run this where the key may live, with a private state directory:

```bash
cardea --state-dir PRIVATE_DIR vnext principal register \
  --kind app --label LiveView \
  --launch-url https://reader.example.org/ \
  --callback https://reader.example.org/auth/callback \
  --capability oidc.login@https://reader.example.org \
  --capability token.mint@https://reader.example.org:openid \
  --export-secret-file /run/secrets/liveview-cardea.json
```

The first line of output has the review link and `account_epoch`. The owner approves the request there. Repeat the command to continue waiting. The last line has `principal_id`, `generation` and `key_id`.

The exported file is the signing key. Keep it at mode 0600, owned by the user that runs LiveView, and out of any repository. Cardea keeps no copy. For an existing Principal follow the rotation procedure below.

There is one callback. The app uses it too: it signs in through the system's browser and needs no registration of its own.

## 2. Configure

Create a file such as `/etc/liveview/auth.toml`:

```toml
issuer = "https://cardea.example.org/oauth2/v4"
public_origin = "https://reader.example.org"
key_file = "/run/secrets/liveview-cardea.json"
key_generation = 1
capability_generation = 1
account_epoch = 1
# Key ids (kid) of the issuer's ID-token keys, from <issuer>/jwks. Compare them
# with a source other than the network. List old and new while they rotate.
id_token_key_ids = ["KID"]
# The owner's subject at Cardea.
allowed_subjects = ["SUBJECT"]
# Sessions only. Mode 0600; created when missing.
database = "/var/lib/liveview/auth.sqlite"

# Optional, with their defaults:
# edge_key_file = "/run/secrets/liveview-edge"  # absent by default
# session_idle_days = 30
# session_max_days = 90
# accept_access_token = false
# trusted_proxies = []      # e.g. ["127.0.0.1", "192.0.2.0/24"]
```

- `key_generation` is `generation` from the registration. `capability_generation` starts at 1 and rises with each approved `principal propose-update`. `account_epoch` changes when the owner resets the account. Cardea refuses a wrong value, and the reader then shows that sign-in is not available.
- `accept_access_token` keeps `LIVEVIEW_ACCESS_TOKEN` as a machine credential beside sign-in, for example for the [library CLI](library-cli.md). Set it only after you removed the token from every proxy. A proxy that adds it would let everyone in, so the server refuses to start with the token present and this setting off.
- `trusted_proxies` names the proxies in front of LiveView, as addresses or networks. They must append the caller's address to `X-Forwarded-For`, and nobody else may be able to connect from these addresses. Without it, everyone behind a proxy counts as one client in the limit below.

The server reads the file named by `LIVEVIEW_AUTH_CONFIG_FILE`. Any mistake in it stops the server at startup.

### Optional edge key

An edge proxy can screen requests by the first 16 characters of a session token. Leave `edge_key_file` unset to keep all 32 bytes random. With the key configured, new browser and app sessions use its 12 bytes followed by 20 fresh random bytes. LiveView still checks the whole token.

Create a new file as the LiveView user in a private directory. Keep it out of logs and source control.

```bash
(umask 077 && set -C && python3 -c 'import secrets; print(secrets.token_urlsafe(12))' > /run/secrets/liveview-edge)
```

Set `edge_key_file` in the sign-in configuration to the absolute path and restart. The file must be private (0600) and contain exactly 16 unpadded base64url characters with an optional final newline. A missing, unreadable or invalid file stops startup.

Keep `/auth/session` and the other public routes reachable without a token. Before enforcing the prefix, let devices with older tokens sign in again. To rotate, generate a separate file, allow both prefixes at the edge, then switch the file path and restart. Remove the old prefix from the rule after devices sign in again. Rotation leaves existing sessions valid on the server. Revoke a lost device's session separately.

## Switch an existing Principal to v1

A rotation ends the old key of **one Principal** as soon as it is approved. Backends on different public origins have their own Principal and callback: follow these steps for each one separately, and leave the others on v4 until their own key is rotated. Selecting v1 on a backend whose key is not rotated stops its sign-in. If several backends use the same Principal, stage all of them first and switch them together.

Keep the same public origin, subject, session database, edge prefix and preflight rules. Every device must sign in again after the switch. Downloaded books and progress stay on the device.

Both versions request only `openid`. The v4 code exchange returns a PoP access token which LiveView discards. There is no separate mint or introspection request. V1 needs only `oidc.login`. It authenticates with an Ed25519 assertion and checks the RS256 ID token. LiveView discards the opaque UserInfo bearer without using it.

Set top-level `cardea_version` in TOML and `CARDEA_VERSION` on the Worker. Both accept only `"v4"` (the default when absent) or `"v1"`. Only the selected registration and key are checked. Keep the v4 fields above while staging. Append this table **after** all top-level settings, substituting the existing Principal, its new Cardea key ID, the registered callback, the owner's subject and independently verified RSA key IDs from the issuer's `/jwks` endpoint.

```toml
[cardea_v1]
issuer = "https://cardea.example.org/oidc/v1"
principal_id = "PRINCIPAL_ID"
kid = "NEW_CARDEA_KEY_ID"
callback_uri = "https://reader.example.org/auth/callback"
subject = "SUBJECT"
id_token_key_ids = ["RSA_KID"]
seed_file = "/run/secrets/liveview-v1"
```

Use a private file (0600) containing the new 32-byte Ed25519 seed as 43 canonical unpadded base64url characters with an optional final newline. The Worker secret `CARDEA_V1_SEED` is the same string without a newline. Set `CARDEA_V1_PROFILE` to a JSON string containing the table's six public fields, omitting `seed_file`. Use the exact canonical HTTPS issuer URL, without credentials, query or fragment. Pin all supported signing keys in the set, up to four. The Principal's `kid` is Cardea's framed key ID, distinct from the issuer's RSA thumbprints.

1. Install the dual-version release on the backend with v4 selected. Stage the v1 profile and secret of its Principal. Confirm existing v4 sessions still work. Check v1 metadata, callback and pins, and prepare the configuration change before requesting approval.
2. Propose rotation of the existing Principal on v4 with proofs from both keys (`vnext principal rotate --v1` for a broker-managed Principal). Poll on v1 with the proposed key. While pending, leave the backend on v4. If denied, stay on v4.
3. Once approved, switch the backend at once: deploy the Worker with `CARDEA_VERSION=v1`, or set `cardea_version = "v1"` and restart the home server. New sign-ins fail between approval and activation. Restart any interrupted sign-in.
4. Verify fresh browser and app sign-ins at its public origin, then retire the old hybrid secret. There is no database migration. A session, pending sign-in or app code from one mode cannot open the other. The reader asks for sign-in again. Leave downloaded books, queued writes and progress on the device.

**Rollback after approval** requires another rotation. Generate a fresh hybrid key, stage its v4 export and Worker hex seed, and prepare the v4 pins, issuer, subjects and generation fields on each backend that uses this Principal. Propose rotation from v1 with proofs from both keys, then poll on v4 with the new key. On approval use the returned generations and current account epoch. Activate v4 at once, verify sign-in and retire the v1 secret. Never reuse a retired key. Unexpired sessions from the restored mode can work again unless revoked.

## 3. Switch on

The order matters. Once sign-in is on, an app without a session cannot download updates.

1. Deploy the new server **without** `LIVEVIEW_AUTH_CONFIG_FILE`. Nothing changes for readers.
2. Open the reader once on every device, and install the offered update in browsers. The web update brings the sign-in screens and the queue that keeps writes while signed out.
3. Install the new native app on every device. It adds the system browser session, the Keychain, and credentials for audio, downloads and the widget.
4. Set `LIVEVIEW_AUTH_CONFIG_FILE` and restart. Check that `/api/version` answers 200, that `/api/books` answers 401 without a session, and that you can sign in.
5. Sign in on each device. Then expose the server.

A device that missed step 2 or 3 keeps its downloaded library. A browser offers the update on its next visit. An old app shows "Update the app to sign in" if it has the web update; otherwise it reads offline until the new app is installed.

### Limits

To stay inside Cardea's limits, LiveView starts at most 4 sign-ins in 5 minutes. Browsers that never signed in here share 3 of them, and one address gets 2. One start in 5 minutes is always left for browsers that signed in here before, whatever strangers do; your devices share it. This holds for the app too, because it signs in through Safari's cookies. Existing sessions are never affected.

A new device, or one whose cookies were cleared, can still be told to wait when strangers use several addresses at once. Limit requests to `/auth/start` at the edge against that. After two unfinished attempts a new device waits up to 5 minutes by itself.

## Sessions

```bash
liveview sessions list
liveview sessions revoke SESSION_ID
liveview sessions revoke --all
```

The commands use the same variable and file as the server, and work while it runs. Readers can sign out in the settings, on one device or on all.

Revoking all sessions, by command or by "Sign out on all devices", also makes every device count as new in the limits above.

Signing out keeps downloaded books and progress on the device. To clear a device, remove the app or the site's data.

If Cardea is down, nobody can sign in, but existing sessions go on.

## Roll back

**While native readers are signed in, keep the server at a version that supports the `x-lv-` preflight header.** Older servers refuse a newer reader's CORS preflights for the API and the update manifest, even when `edge_key_file` is unset. Deploy the server change before distributing the reader update. Keep header names and preflight header lists out of logs because they contain the lowercased token prefix.

Remove `LIVEVIEW_AUTH_CONFIG_FILE` and restart. **The library is then open to everyone who can reach the server**, so take it off the public address first. Readers notice by themselves and hide the account section. The session file can stay; sessions work again when sign-in returns.

To withdraw the registration, the owner revokes the application in Cardea. LiveView sessions go on until they end, so also run `liveview sessions revoke --all`.

## Try it locally

This serves the embedded reader with a stand-in issuer and throwaway keys at `http://localhost:4170`, after `just build`:

```bash
cargo test --features embedded serve_local_sign_in -- --ignored --nocapture
```

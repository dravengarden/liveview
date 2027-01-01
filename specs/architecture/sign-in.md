---
type: living_spec
status: current
description: Optional sign-in with a Cardea v4 issuer, sessions, route access, and the credentials of each client.
---

# Sign-in

Sign-in is optional and off by default. It protects one owner's library on a public address; it is not multi-user authorization. The issuer uses [Cardea](../decisions/adr-0012-optional-cardea-sign-in.md) v4 by default or v1 by explicit selection. The [operator guide](../../docs/sign-in.md) covers registration, activation and rollback.

## Server

### req-sg0001: Off means unchanged, half on means stopped

Without `LIVEVIEW_AUTH_CONFIG_FILE` there MUST be no sign-in route, header, cookie, storage or outgoing request, and every route behaves as before. With it, any missing, malformed, unknown or insufficiently private setting for the selected mode MUST stop the server at startup. So does another variable that starts with `LIVEVIEW_AUTH`, and `LIVEVIEW_ACCESS_TOKEN` without `accept_access_token`: a proxy that adds that token to every request would let everyone in.

- Verified-by: `test:src/http/access_tests.rs::without_sign_in_there_are_no_auth_routes_or_headers`
- Verified-by: `test:src/auth/config.rs::sign_in_is_off_without_the_variable_and_never_by_mistake`
- Verified-by: `test:src/auth/config.rs::every_missing_or_malformed_setting_is_an_error`
- Verified-by: `test:src/auth/config.rs::a_key_file_error_never_shows_the_key`

### req-sg0002: Every route names its access

Every route MUST be declared through the table in `src/http/access.rs` with an access class, so that a new route cannot be public by omission. With sign-in on, only these are public:

| Public | Why |
|---|---|
| `/auth/session`, `/auth/start`, `/auth/callback`, `/auth/app/session` | Sign-in itself; they reveal whether the caller is signed in and nothing about the library |
| `/api/version` | Health and the build id, which the public page contains anyway |
| `/`, `/assets/*` and other files of the page | The minimal shell: code without content. An installed reader must start offline and offer to sign in |

Content, state, audio, speech, `/ws`, `/api/ingest` and the app's update bundle (`/app-dist/*`, also when reached as a file of the page) need a session or an accepted machine credential. Responses to them MUST NOT be stored by a shared cache.

- Verified-by: `test:src/http/access_tests.rs::every_route_needs_a_session_unless_it_is_listed_here`
- Verified-by: `test:src/http/access_tests.rs::routes_are_only_declared_through_the_table`
- Verified-by: `test:src/http/access_tests.rs::the_page_is_public_but_the_update_bundle_inside_it_is_not`

### req-sg0003: The profile

The home server and Worker MUST select only v4 (default) or v1, validate only the active registration and never fall back. Both MUST use pushed authorization requests, state, S256 PKCE, a fresh `private_key_jwt` for each POST and an ID token checked for issuer, audience, nonce, time, type, pinned key ID and allowed subject. Issuer requests MUST use HTTPS, bounded time and JSON bodies, without redirects.

V4 requires both ML-DSA-65 and Ed25519 signatures and the matching request and receipt. V1 pins the configured canonical HTTPS issuer without userinfo, query or fragment, requires exactly one matching callback `iss`, signs with EdDSA and verifies RS256 with pinned RSA signing keys of 2048 to 4096 bits. Authentication MUST occur no earlier than ten seconds before the transaction starts. Neither path uses the access token. Sessions, browser transactions and app handoffs MUST be confined to the selected mode. V4 keeps its existing hashes. V1 hashes the ASCII prefix `liveview:v1:` followed by the entire encoded credential. Switching MUST leave the device replica, pending writes and progress intact.

- Verified-by: `test:src/auth/cardea.rs::cardea_v1_vectors`
- Verified-by: `test:src/http/sign_in.rs::v1_sign_in_over_http`
- Verified-by: `test:src/auth/hybrid.rs::keys_and_signatures_match_the_golden_vectors`
- Verified-by: `test:src/auth/hybrid.rs::every_negative_golden_vector_is_refused`
- Verified-by: `test:src/auth/hybrid.rs::a_key_set_with_an_unpinned_or_repeated_key_is_refused`
- Verified-by: `test:src/auth/cardea.rs::requests_are_sorted_escaped_and_signed_over_their_exact_bytes`
- Verified-by: `test:src/auth/cardea.rs::an_id_token_must_answer_this_request_now`

### req-sg0004: Browser sessions

A browser session MUST live in a `__Host-` cookie with `Secure`, `HttpOnly` and `SameSite=Strict`. A write or WebSocket with that cookie needs the public origin as its `Origin`. A sign-in is bound to the browser that started it, works once, and cannot be started or redirected by another site.

A phone can lose the answer to its callback and send the request again. For two minutes after a browser sign-in was taken, the same callback with the sign-in's own cookie and state MUST give the same answer with the same session token, so that the order in which the answers arrive does not matter. The token is therefore derived from the secret in that `HttpOnly` cookie, whose stored hash does not reveal it. The issuer's code MUST NOT be used again. A repeat that arrives while the first callback waits for the issuer waits for it, up to about six seconds. Without the cookie, after a revocation, or for an app's sign-in, a repeat gives nothing.

- Verified-by: `test:src/http/access_tests.rs::a_browser_signs_in_uses_the_library_and_signs_out`
- Verified-by: `test:src/http/access_tests.rs::a_sign_in_cannot_be_started_or_steered_by_another_site`
- Verified-by: `test:src/http/access_tests.rs::a_repeated_callback_signs_the_same_browser_in`
- Verified-by: `test:src/auth/sqlite.rs::a_taken_browser_sign_in_is_known_for_a_short_time`

### req-sg0014: Strangers cannot use up sign-in

The issuer blocks an application that starts more than five sign-ins in five minutes, and anyone can start one. The server MUST stay below that in every case, and a stranger MUST NOT keep out a browser that signed in before. In any five minutes:

| Who | Starts |
|---|---|
| Everyone together | 4 |
| All browsers without a marker | 3 |
| One client address without a marker | 2 |

So one start is always left for known browsers, which share it, and one address cannot keep out a new device. Strangers with several addresses still can. All counts are one conditional insert.

A finished sign-in leaves a random marker in a persistent `__Host-` cookie, `HttpOnly` and `SameSite=Lax`, for 400 days. It grants this allowance and nothing else, and only its hash is stored. Signing out keeps it. Revoking everything forgets all markers, because a lost device could use up the allowance with its own. The app gets the marker the same way: its sign-in runs in a system browser session that is not ephemeral and so shares Safari's cookies.

The client address is that of the connection. `X-Forwarded-For` counts only when the connection comes from an address in `trusted_proxies`, and only back to the first address that is not in it. An IPv6 client counts by its /64. Addresses are kept with the sign-in and removed when a later start finds it more than an hour past its end.

- Verified-by: `test:src/http/access_tests.rs::a_stranger_cannot_keep_a_known_browser_from_signing_in`
- Verified-by: `test:src/http/access_tests.rs::one_address_cannot_keep_out_a_new_device`
- Verified-by: `test:src/auth/sqlite.rs::strangers_leave_part_of_the_allowance_to_known_browsers`
- Verified-by: `test:src/auth/proxies.rs::a_header_counts_only_as_far_as_a_named_proxy_wrote_it`

### req-sg0005: App sessions

The app MUST sign in through the system's browser session. It sends an S256 challenge and a state, and gets back a one-time code that lasts 60 seconds and is worth nothing without the verifier. Code and verifier are exchanged in a request body. A session token MUST NOT appear in a URL.

- Verified-by: `test:src/http/access_tests.rs::an_app_signs_in_with_a_verifier_only_it_knows`
- Verified-by: `test:web/src/session.test.ts::the app redeems its one-time code with the verifier of its own challenge`

### req-sg0015: Optional edge key

Session tokens MUST be 32 bytes encoded as 43 unpadded base64url characters. By default an app's are all random and a browser's all derived from the random secret of its sign-in (req-sg0004). When configured, `edge_key_file` MUST name a private file by absolute path with 12 random bytes encoded as 16 base64url characters and an optional final newline. Its value MUST never be logged. New browser and app tokens then start with those bytes followed by 20 bytes made the same way. Lookup MUST use the hash of the entire token and remain independent of the configured key so that existing sessions survive rotation.

- Verified-by: `test:src/auth/config.rs::edge_key_must_be_private_and_well_formed`
- Verified-by: `test:src/http/access_tests.rs::edge_key_changes_issuance_but_only_the_whole_token_opens_a_session`
- Verified-by: `test:src/http/access_tests.rs::an_app_signs_in_with_a_verifier_only_it_knows`

### req-sg0006: Sessions end

A session ends after its idle time, after its maximum time, on sign-out, or when revoked for one device or for all (`/auth/logout`, `liveview sessions revoke`). An open WebSocket MUST close with 4401 within a minute of that. Only hashes of tokens are stored.

Idle time runs from the last use. Every request for content or state is use, including the regular checks of a page that is visible. A hidden page polls nothing. What a page left open does regardless is not use: opening and holding the WebSocket, telemetry, and `/auth/session`, which a reader also asks when its socket is interrupted.

Revoking everything also ends each sign-in under way, up to one whose code the issuer is checking at that moment: the session or handoff is inserted only if its sign-in was not revoked, in the same statement.

- Verified-by: `test:src/auth/sqlite.rs::sessions_end_by_idleness_age_and_revocation`
- Verified-by: `test:src/http/access_tests.rs::a_socket_needs_a_session_and_closes_when_it_is_revoked`
- Verified-by: `test:src/http/access_tests.rs::a_page_left_open_does_not_keep_an_idle_session`
- Verified-by: `test:src/auth/sqlite.rs::revoking_everything_also_ends_a_sign_in_that_waits_for_the_issuer`

### req-sg0007: Storage that D1 can run

Sign-ins, handoffs and sessions MUST stay behind the `AuthStore` trait in `src/auth/store.rs`, apart from the content store. The SQLite implementation uses one file named by the configuration. Its statements are SQLite dialect, and each one-time use or revocation is one conditional statement, never a transaction around application code. Token verification and session rules do not depend on the host.

- Verified-by: `test:src/auth/sqlite.rs::a_sign_in_is_taken_once_by_its_own_state_and_in_time`
- Verified-by: `test:src/auth/sqlite.rs::concurrent_use_of_one_handoff_gives_one_session`
- Verified-by: `test:src/auth/sqlite.rs::revoking_everything_also_ends_what_is_under_way`
- Verified-by: `test:src/auth/sqlite.rs::the_file_is_private_and_keeps_revocations_across_a_restart`

### req-sg0008: Refusals are recognizable

A refusal for want of a session MUST carry `x-liveview-auth: required` and no body. A store failure carries `unavailable` and 503, so an outage is never shown as being signed out. A refused `PUT` to `/api/progress` or `/api/settings` answers 503, because readers built before sign-in drop a queued write on any 4xx.

- Verified-by: `test:src/http/access_tests.rs::a_broken_store_is_not_a_signed_out_reader`
- Verified-by: `test:src/http/access_tests.rs::every_route_needs_a_session_unless_it_is_listed_here`
- Verified-by: `test:src/http/access_tests.rs::each_way_to_fail_has_its_own_outcome_and_no_session`

## Reader

### req-sg0009: The library outlives the session

An expired session, a refusal, an unreachable server and signing out MUST NOT remove or hide downloaded books, reading progress or queued writes. Queued writes are delivered with the next session. Signing out ends the session on the server first, and says so when the server cannot be told. Signing out everywhere with a session that is over already signs out only this device, and MUST say that the others were not. Someone who gives a device away removes its data by removing the app or the site's data.

- Verified-by: `test:web/src/session.test.ts::signing out touches nothing that is stored for reading`
- Verified-by: `test:web/src/session.test.ts::an unreachable server does not end a session`
- Verified-by: `test:web/src/session.test.ts::signing out everywhere with an ended session does not claim the other devices`
- Verified-by: `test:web/src/session-clients.test.ts::a queued write outlives the session and is delivered with the next`
- Verified-by: `test:web/src/session-clients.test.ts::a refusal is never taken for the library`

### req-sg0010: Nobody is asked without need

The reader MUST learn about sign-in only from a server that refuses it. It then offers to sign in on the shelf, in place of a chapter that did not open, and in the settings, never over a chapter that did. Signed in, signing in, ended, unfinished, denied, expired, refused, too many attempts, service unavailable and no connection each have their own text. While signed out the live socket rests, and nothing is reported as an outage.

While this device has no book to show, the offer MUST be a page of its own in place of the shelf, never an empty library. The first installation of the service worker downloads the whole shell, so it MUST wait until the library has answered: it would compete with the sign-in for the connection.

- Verified-by: `test:web/src/session.test.ts::background installs wait until the library opens`
- Verified-by: `test:web/src/account/account.test.tsx::the sign-in page replaces only a shelf without books`

A 403 from the library without `x-liveview-auth` can come from the edge. The reader MUST ask `/auth/session`. A confirmed sign-out MUST follow the ordinary sign-in path, preserve queued edits and never mark the resource missing.

- Verified-by: `test:web/src/session.test.ts::an edge refusal checks the session and keeps queued edits`

Tabs of one browser share the session. A tab MUST follow a sign-in or sign-out of another without a reload: the shared `lv.session` value only tells it when to ask the server.

- Verified-by: `test:web/src/session.test.ts::a tab follows the sign-in of another tab, by asking the server`
- Verified-by: `test:web/src/session.test.ts::an answer from before another tab signed in does not stand`
- Verified-by: `test:web/src/session.test.ts::a server without sign-in is never asked about one`
- Verified-by: `test:web/src/session.test.ts::every way out of the app's sign-in has its own outcome`
- Verified-by: `test:web/src/session.test.ts::a sign-in that comes back without a session was denied, cancelled or too late`
- Verified-by: `test:web/src/account/account.test.tsx::each outcome of a sign-in has words of its own in both languages`
- Verified-by: `test:web/src/session-clients.test.ts::the socket rests while signed out and connects again after signing in`

### req-sg0011: Sign-in is not app content

The service worker MUST leave `/auth/` to the browser and MUST NOT store a redirected answer.

- Verified-by: `test:web/src/pwa.test.ts::sign-in is never answered from, or kept in, a cache`
- Verified-by: `test:web/src/pwa.test.ts::a redirected answer is shown but not kept as app content`

### req-sg0012: How each client authenticates

A browser sends its cookie with everything. The app's page and server have different origins, so there each caller carries the token from the Keychain. The token goes only to the selected server, and only over HTTPS or loopback.

| Caller in the app | Credential |
|---|---|
| Every `fetch` of the page: content, progress, settings, speech, APM, update manifest | `Authorization`, added by the innermost `fetch` layer (`web/src/session.ts`) |
| Replica worker | Its own copy of the token, `Authorization` |
| WebSocket | A `lv-session.` subprotocol; the server selects `liveview.v1` and never echoes the token |
| `<img>` and embedded files | Fetched with the token and shown as a blob; an HTML file then has an origin of its own |
| Update files (`/appshell/putFromUrl`) | The page's `Authorization`, forwarded by the Rust host |
| `AVPlayer` | The session cookie, for that request only |
| Audio downloads, lock-screen artwork, widget snapshot | `Authorization` (`NativeSession`) |
| Widget process | `Authorization` from the shared Keychain group; without that entitlement, the snapshot it has |

The app page and replica worker MUST send `x-lv-<key>: 1` alongside the session bearer on the same private routes to the selected origin. The key is the first 16 characters of the token in lowercase. This lets the edge recognize the header name in a preflight that has no credentials. The server MUST never log the name or use it to authorize a request. Cookie-only browsers and native HTTP clients need no such header.

The Keychain entry holds the token together with the servers that the reader's page named. The widget MUST ask that entry whether its server may have the token; the address in the shared defaults decides nothing.

Every script message handler of the app MUST ignore messages that do not come from the main frame at `lvsync://localhost`, because a chapter can embed a page of its own.

The server never redirects these requests. The Rust host follows no redirect, and native `URLSession` requests follow none to another origin. `AVPlayer` offers no hook for this. Its cookie is bound to the server's host, so another host does not get it, but another port of that host would.

- Verified-by: `test:app/src-tauri/src/host.rs::a_redirect_is_refused_and_never_followed`
- Verified-by: `test:web/src/session.test.ts::only the chosen server, over a private route, sees the app's token`
- Verified-by: `test:web/src/session.test.ts::requests carry the token beside their own headers`
- Verified-by: `test:web/src/session-clients.test.ts::the app's images and files arrive with its session`
- Verified-by: `test:web/src/session-clients.test.ts::a redrawn chapter keeps the images it has, and gives them up when it closes`
- Verified-by: `test:web/src/native-host.test.ts::the overlay download carries the session in a header, never in the URL`
- Verified-by: `test:app/src-tauri/src/host.rs::a_session_takes_only_private_routes_and_is_never_printed`

### req-sg0013: Older apps

Sign-in in the app needs the additive `lvNativeSession` handler. An app without it MUST keep its downloaded library and say that it needs an update. The handler answers only the main frame.

- Verified-by: `test:web/src/session.test.ts::an app without the handler, or without HTTPS, does not start a sign-in`

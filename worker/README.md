# LiveView Worker

Run from the repository root in the pinned Nix shell.

```sh
nix develop -c just cloudflare-test
nix develop -c just cloudflare-import /path/to/copy
nix develop -c just verify
```

The tests build the Rust release and reader, type-check the Worker and its tools, then run
workerd through Bun and Miniflare. The issuer is a second local test script. It checks
the Cardea vectors, signed assertions and PKCE. Production has one Worker and one
LiveHub instance. No account, Wrangler login, remote database or bucket is used.

## Local import

Give the importer a **copy** containing schema-version-2 `liveview.db` and
`objects/<shard>/<key>`. An optional second argument names an absolute path to
a read-only sign-in database copy. Only sessions and known browser markers cross
over. No pending approvals, handoffs or scripts are copied.

The command writes to `worker/.local/state`. Use an empty destination or resume the
same snapshot. It checks SQLite integrity, filters a private in-memory copy, advances
the epoch once, drops audio and marks of disabled books (including recordings and
pack lines), checks BLAKE3 and sizes, and uploads objects before copying rows.
Restarting skips verified objects. Keyed upserts can replay after any table or chunk.
An ordered count and digest comparison detects extra or missing rows in each table.
Use a separate local state directory for a different snapshot. This command does
not synchronize subsequent changes between two running servers.

## Build and boundaries

`build.ts` reads the Rust SQL files and C1's conditional queries at build time.
The shared schemas stay in `src/store/sql/schema.sql` and `src/auth/schema.sql`.
The Worker-specific counters, archive and script conditions supplement the named
queries. D1 executes each multi-statement mutation in one batch.
The same build stages the reader, hashes inline recovery scripts for CSP, and
expands `edge.txt` into `.local/edge.txt` with exact static paths. The private
app bundle is served through authenticated `/app-dist/` routes. Worker logs and
preview addresses are disabled. The checked-in resource identifiers are placeholders.

Deployment supplies two secrets. `HAWK` is the full service bearer with a 16-character
base64url edge prefix and at least 20 more random bytes. `CARDEA_SEED` is the exported
64-byte signing seed in hex. Supply `PUBLIC_ORIGIN`, `ISSUER`, `CLIENT_ID`,
`KEY_GENERATION`, `CAPABILITY_GENERATION`, `ACCOUNT_EPOCH`, `PINNED_IDS` and
`ALLOWED_SUBJECTS` from the registration. The last two are arrays. Optional settings
are described by `Env` in `src/store.ts`. The optional APM credential is configured
by its unpadded base64url SHA-256 digest. Ingest accepts and discards batches as on
a Rust server without a telemetry sink.

Keep the host and edge placeholders private when substituting them. The two
custom block expressions distinguish credential-free CORS preflights by the
lowercase header name in Access-Control-Request-Headers. Every actual content
request still requires a full credential. The emergency expression starts disabled.
The public rate rule covers all methods. Browser tests exercise a local edge model.
Cloudflare ordering, available rule slots, plan limits, and billing require the
separate comparison environment.

Both D1 databases use the Asia-Pacific hint without replicas. The Standard R2 bucket
uses the same hint, no CORS or public addresses, 30-day expiry for `derived/dag/`
and one-day multipart cleanup. These are resource settings outside the Worker.
The `derived/marks` duration index avoids an R2 read per chapter during list assembly.

## Machine contract

Only the full Hawk bearer opens `/internal/`. Requests use JSON unless sending
object bytes. A lost fence or lease returns 409.

| Endpoint | Request and result |
| --- | --- |
| PUT or GET `/internal/objects/{hash}` | PUT bytes with their MIME type. The Worker verifies the digest and registers the object. GET returns stored bytes. |
| POST `/internal/publish` | `op` is `lease`, `renew`, `release`, `gc`, `read` or `commit`. Lease returns a token. Renew, release and GC take that token. Repeat GC until deleted is zero. |
| POST `/internal/speech` | `op` is `online`, `missing`, `read`, `script`, `archive`, `attach`, `enqueue`, `claim`, `renew`, `release`, `fail` or `finish`. |
| GET `/internal/backup/{table}?offset=0` | Up to 250 rows ordered by primary key. Only shared content tables are available. Skip generated columns on restore. |
| GET or PUT `/internal/usage` | GET returns the day and mode. PUT accepts `{"lift":true}` for the current UTC day only or `{"mode":"normal"}` / `{"mode":"saver"}`. The control remains reachable in saver mode. |
| POST `/internal/revoke` | Send the session `id` to revoke and close its sockets. |

A read takes `statement: [name, ...parameters]` from the read allowlist.
A commit takes `token`, `expected` (old root or null), `revision` (policy revision),
`hashes` (all references), `root`, `text` and `audio` (tree keys), `policies_changed`
and `steps`. Each step uses the named statement format with JSON lists encoded as
strings of at most 1.5 MB. Additional `publish_fence_more` lists run before all
mutations. The Worker supplies the opening fence and final root move. A publish
sends TreeUpdate and SpeechQueued to LiveHub.

Speech work uses `key: [book, rendition, lang, path]`. Missing accepts an optional
`book`. Archive takes `content`, `audio` and `voice` to attach matching audio
without highlights. Script takes `body` and `script` hashes. Attach takes
`script`, `voice`, `revision`, `audio` and optional `marks`. Enqueue takes
`revision` and `jobs` in the shared job_enqueue array format. Claim accepts
`interactive` and returns `job` or null plus `revision`. Append the job profile
to the key and send its lease as `token` for renew, release, fail or finish.
Finish also takes `revision`, `audio`, `marks` and the default job's recipe as
`voice`. Renew every 30 seconds. The lease lasts 120 seconds. Automatic claims
are counted atomically in the negative UTC day row of usage_day, separately from
the positive day budget. A failed job stops after three attempts.

## Compatibility and measured costs

The current Rust server keeps legacy resources alongside optional version 2
documents. The Worker preserves the `?body=2` opt-in, `.v2` root suffix, legacy
addresses, and packed transcript and unit answers. Progress reads keep the
installed three-field shape. The shared write retains the previous device's
position and clears a block on a share-only write. The Worker queues missing
enabled speech and answers 503 with Retry-After while Hawk works. Rust can
synthesize locally. Both serve existing audio and refuse to start work for a
disabled book. The Worker honors If-Range and supplies an object ETag.

The comparison below uses the design's **What each action uses** as the estimate.
The local trace uses two generated books, one with audio, three chapter rows and
shared resources. It forces one native preflight per request, ignoring browser
preflight caching. A new device starts with a cold edge cache and already-built
DAG and lists in R2. D1 counts come from query metadata for the action, including
session lookups. Counter maintenance and test fixture setup are separate.

| Action | Design requests | Design D1 read/write | Design R2 reads | Local requests + OPTIONS | Local D1 read/write | Local R2 read/write |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Unchanged app | 9 | 7,000 / 0 | 0 | 9 + 9 | 23 / 0 | 0 / 0 |
| Downloaded chapter | 1 | 36 / 0 | 0 | 1 + 1 | 3 / 0 | 0 / 0 |
| Cold chapter | 3 | 40 / 0 | 2 | 3 + 3 | 23 / 0 | 2 / 0 |
| New device without audio | 700 | 8,000 / 0 | 690 | 12 + 12 | 21 / 0 | 7 / 0 |

A separate stress fixture has 159 books and 6,360 chapters, each with audio,
marks, a document and blocks. Its cold version 2 DAG read 90,319 D1 rows and
its cold list pack read 45,638. Each wrote one derived R2 object. The design
estimated 20,700 rows each. The fixture has denser joins and includes legacy
and version 2 data. These local counts do not predict the actual library's bill.

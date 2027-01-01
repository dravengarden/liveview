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
LiveHub instance. Verification uses local services only, including an HTTP stand-in for import.
The gate also runs `tests/remote.ts` and `tests/journey.ts` against the release
binary. The latter imports an initial book and reader session, publishes new text
from the home server, requests audio, observes the Rust consumer claim the job,
and checks the resulting CAF bytes against both the DAG and a verified backup.
It requires a completed home comparison with no differences.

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

## HTTP import

The same command accepts `--dry-run` after the directory and optional sign-in copy.
It verifies the filtered local input without credentials or network access and prints
counts, object bytes and expected API calls for an empty destination. The put and
verification counts include a snapshot marker. Retries and resume checks are extra.

Only `--remote` without `--dry-run` writes through the account APIs. Supply
`CLOUDFLARE_ACCOUNT_ID`, `LIVEVIEW_D1_ID`, `LIVEVIEW_AUTH_D1_ID`,
`LIVEVIEW_R2_BUCKET` and `CLOUDFLARE_API_TOKEN` through the environment.
Use two distinct D1 databases and a dedicated bucket. Keep the destination offline
and use a single importer until verification completes. There is no cross-service
transaction. The importer uses [D1 query](https://developers.cloudflare.com/api/d1/methods/query/)
and R2 [list](https://developers.cloudflare.com/api/r2/objects/methods/list/),
[get](https://developers.cloudflare.com/api/r2/objects/methods/get/) and
[put](https://developers.cloudflare.com/api/r2/objects/methods/put/).

Both destinations bind the ordered table and file digests to `import/snapshot`.
An unmarked nonempty bucket, an unexpected table, conflicting rows or a different
snapshot stops the import before writes. Repeat with identical inputs after an
interruption. The HTTP importer verifies every existing object by reading it back
before resuming, checks each new upload the same way and compares table counts
and BLAKE3 digests in primary-key order. It skips completed tables and safely
replays incomplete ones. The root row comes last. Up to four object transfers run
at once. D1 calls run serially. Rate limiting and temporary server errors pause
new work across all transfers for Retry-After (seconds or HTTP date) or exponential
backoff, with six attempts per call.

## Build and boundaries

`build.ts` reads the Rust SQL files and C1's conditional queries at build time.
The shared schemas stay in `src/store/sql/schema.sql` and `src/auth/schema.sql`.
The Worker-specific counters, archive and script conditions supplement the named
queries. D1 executes each multi-statement mutation in one batch.
The same build stages the reader, hashes inline recovery scripts for CSP, and
expands `edge.txt` into `.local/edge.txt`. Only the named root files and the
`/assets/` and `/katex/` prefixes bypass the edge credential check for static
delivery. The private app bundle is served through authenticated `/app-dist/`
routes. The build checks that every exemption matches the static router.
The first expression is 1,402 bytes with a 40-character host and two keys.
The build fails above 3,000 bytes. To render private expressions after building,
supply `EDGE_HOST` and `EDGE_KEYS` (one or two comma-separated 16-character
base64url prefixes) to `nix develop -c bash -c 'cd worker && bun rules.ts'`.
Keep the resulting ignored `.local/private-edge.txt` private. Both keys apply to
the preflight and actual credential checks during rotation.

Cloudflare's [Worker routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)
normally sends asset misses to the Worker. [Negative patterns take precedence](https://developers.cloudflare.com/workers/static-assets/binding/).
The [404-page routing diagram](https://developers.cloudflare.com/workers/static-assets/routing/static-site-generation/)
sends explicit exclusions directly to asset serving, where a miss uses the nearest
`404.html`. Relying on a default asset lookup alone would leave a fallback to
the Worker. In local workerd, invented names under both prefixes returned 404
for GET, HEAD and navigation, and 405 for POST. None advanced the Worker
invocation counter.

[Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
are enabled with invocation logs and traces off. Unexpected request errors emit
one JSON line containing only the declared route pattern, response status and
a fixed error class. Preview addresses are disabled. Resource IDs are placeholders.

Select Cardea with `CARDEA_VERSION`. Absent or `v4` uses the original registration below.
For `v1`, keep `PUBLIC_ORIGIN` and `HAWK`. Supply `CARDEA_V1_PROFILE` as a JSON string
with `issuer`, `principal_id`, `kid`, `callback_uri`, `subject` and `id_token_key_ids` (an array).
Set the separate secret `CARDEA_V1_SEED` to the canonical unpadded base64url Ed25519 seed.
Both registrations can be staged together. Unknown versions fail and no error switches modes.
Follow the [rotation and rollback order](../docs/sign-in.md#switch-an-existing-principal-to-v1)
for the Worker's own Principal. Another backend with its own Principal is switched separately.

V4 deployment supplies two primary secrets. `HAWK` is the full service bearer with a 16-character
base64url edge prefix and at least 20 more random bytes. `CARDEA_SEED` is the exported
64-byte signing seed in hex. During rotation, set the optional secret
`PREVIOUS_EDGE_KEY` to the other accepted 16-character prefix. The current
prefix alone issues new sessions. The Worker rejects other prefixes before
looking up a session. Both app handoff values must be canonical base64url
encodings of 32 bytes. Supply `PUBLIC_ORIGIN`, `ISSUER`, `CLIENT_ID`,
`KEY_GENERATION`, `CAPABILITY_GENERATION`, `ACCOUNT_EPOCH`, `PINNED_IDS` and
`ALLOWED_SUBJECTS` from the registration. The last two are arrays. Optional settings
are described by `Env` in `src/store.ts`. The optional APM credential is configured
by its unpadded base64url SHA-256 digest. Ingest accepts and discards batches as on
a Rust server without a telemetry sink. Ingest with an APM or service credential
uses only its rate limit. Reader telemetry relies on the existing 60-second
session cache. A miss returns 401 without a D1 lookup, so a cold reader can
retry after an authenticated reader request. Telemetry never extends the session.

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

## Daily admission and overshoot

Each isolate reserves a request synchronously against the last D1 totals plus
its pending counters. A flush blocks new admissions in that isolate until D1
returns the updated totals. Flushing occurs after 10 seconds, at a daily limit,
or at the first of these batch thresholds.

| Counter | Flush threshold | Daily limit |
| --- | ---: | ---: |
| Requests | 200 | 50,000 |
| D1 rows read | 1,000,000 | 50,000,000 |
| D1 rows written | 500 | 10,000 |
| R2 reads | 2,000 | 50,000 |
| R2 writes | 100 | 2,000 |

An explicit lift applies only to its UTC day. Manual saver mode still wins.
Session status, sign-out, machine revocation and both usage operations keep
their rate checks and remain available independently of the daily budget.

With N stable isolates, successful flushes and no lost pending counters, the
largest request overrun is **200 × (N − 1)**. After the last flush below the
limit, the isolate that flushed can reserve only the remaining slots. Each
other isolate can still submit one stale batch. Three workerd isolates starting
at 49,800 reached 50,400. A separate burst of 300 against one isolate with
250 slots left admitted exactly 250.

Operation counts arrive on completion. Each isolate can have up to one batch
minus one unit unflushed before a crossing, plus the cost of the crossing
operation and other admitted work in flight. With no bound on concurrency,
isolate turnover or per-request work, there is **no fixed global maximum** for
this excess. In a sequential loop of 120 writes of 4,000 rows, the third write
reached 12,000. The other 117 were refused. Batching alone cannot reserve the
unknown cost of parallel work.

## Machine contract

Only the full Hawk bearer opens `/internal/`. Requests use JSON unless sending
object bytes. A lost fence or lease returns 409.

| Endpoint | Request and result |
| --- | --- |
| PUT or GET `/internal/objects/{hash}` | PUT bytes with their MIME type. The Worker verifies the digest and registers the object. GET returns stored bytes. |
| POST `/internal/publish` | `op` is `lease`, `renew`, `release`, `gc`, `read` or `commit`. Lease returns a token. Renew, release and GC take that token. Repeat GC until deleted is zero. |
| POST `/internal/speech` | `op` is `online`, `missing`, `read`, `script`, `archive`, `attach`, `enqueue`, `claim`, `renew`, `release`, `fail`, `finish` or `voices`. |
| GET `/internal/backup/{table}?offset=0` | Up to 250 rows ordered by primary key. Only shared content tables are available. Skip generated columns on restore. |
| GET or PUT `/internal/usage` | GET returns the day and mode. PUT accepts `{"lift":true}` for the current UTC day only or `{"mode":"normal"}` / `{"mode":"saver"}`. The control remains reachable in saver mode. |
| POST `/internal/revoke` | Send the session `id` to revoke and close its sockets. |

The Rust backup command brackets a single read of the volatile counters with
two ordered collections of the other shared tables. It compares each table
before inserting its rows into the temporary copy. A changed table causes a
fresh attempt after 100 ms, then 300 ms, with at most three attempts total.
Persistent churn leaves the destination untouched. Network, authentication,
schema and verification failures propagate without retries.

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
`voice`. Renew every 30 seconds. The lease lasts 120 seconds. Both home SQLite and D1 reserve at most 300 automatic jobs per UTC day
using a negative day row of `usage_day`. A claim with `automatic: false` only
takes reader requests. The Worker always enforces its own allowance. Explicit
requests remain possible after exhaustion. A failed job stops after three attempts.

On connection the home consumer sends `voices` with `installed_voices` and
nullable `default_voice` from the Rust reader environment. LiveHub persists
the last report while the consumer is away. A changed report advances the
epoch and invalidates derived lists. The Worker uses its original bindings
until the first report. Deploy the Worker supporting this operation before the
updated consumer. Garbage collection also invalidates the complete snapshot
and build lease before deleting condemned objects.

The Rust reader groups text before audio, with language and path ordered
within each group. Both speech responses and packed lists follow that order.
An explicit policy default takes precedence. Otherwise the configured voice
list prefers a language match. The legacy fallback comes from the rendition,
then the audio rendition, then the home default. English and Chinese replace
a mismatched fallback with their respective language default.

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
session lookups. The session probe is one of the HTTP requests in the table.
It is exempt from daily admission, leaving eight counted requests for an unchanged
app and eleven for a new device. Counter maintenance and test fixture setup are separate.

| Action | Design requests | Design D1 read/write | Design R2 reads | Local requests + OPTIONS | Local D1 read/write | Local R2 read/write |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Unchanged app | 9 | 7,000 / 0 | 0 | 9 + 9 | 23 / 0 | 0 / 0 |
| Downloaded chapter | 1 | 36 / 0 | 0 | 1 + 1 | 3 / 0 | 0 / 0 |
| Cold chapter | 3 | 40 / 0 | 2 | 3 + 3 | 23 / 0 | 2 / 0 |
| New device without audio | 700 | 8,000 / 0 | 690 | 12 + 12 | 19 / 0 | 7 / 0 |

### Cold rebuilds during speech

`test/plans.ts` runs each statement and its SQLite `EXPLAIN QUERY PLAN` in
local D1 on the same 159-book, 6,360-chapter fixture. The original measurement
used one shared asset hash for all audio, marks, bodies and blocks. The design
estimated 20,700 reads each for the DAG and list pack.

| Statement | D1 reads | Plan and use |
| --- | ---: | --- |
| state | 1 per call | Integer primary key, also checked before saving |
| has_documents | 1 here | Chapter scan, stops at first v2 row. LiveHub remembers the result for this publication |
| dag_chapters | 25,440 | Old ordered chapter scan with rendition, audio, marks and asset primary-key probes |
| document_resources | 44,520 | Old chapter and json_each scans, asset lookup per reference, temporary sort of names |
| speech_sources across books | 19,080 | Old third chapter scan, asset and job probes, temporary sort |
| projection | 6,360 | New ordered chapter scan with default job primary-key probe |
| metadata | 2 | New json_each scan of distinct hashes driving asset primary-key lookups |
| speech_assets | 1 | Variant job scan with audio and marks primary-key probes |
| policies | 1 | Policy scan |
| rendition_voices | 159 | Rendition scan with audio rendition primary-key probe |
| audio flags | 159 | Book scan |
| tree keys | 1 | Integer primary key |
| books | 159 | Book scan in primary-key order |
| renditions | 318 | Scan and sort within book, reused for default languages |
| editions | 318 | Scan and sort within rendition |
| dag_artwork | 159 | Book scan and three asset primary-key probes |

The old list build also ran the full chapter and speech queries. The new build
reads chapters once, expands resources in memory, and creates both DAGs,
both size summaries and the list pack together. On the original fixture the
DAG request fell from **90,319 to 7,641** rows and the following list request
from **45,638 to 1**. Requesting lists first pays the shared build cost instead.
A separate run with 25,440 distinct hashes measured **58,519** rows with
lists first. This difference matters when sizing a real library.

LiveHub keeps the last complete revision and a 60-second build lease in durable
storage. Ordinary automatic completions share one rebuild per minute within a
publication. During that minute the root, DAG, sizes and lists stay together.
A requested recording or the end of the queue publishes the new root immediately.
The Worker checks the job's current automatic flag before removing it and probes
the partial queue index after completion in the same transaction. This includes
reader promotions that happen after claim. Invalidation precedes the chapter-ready
notification. Publication changes, policy revisions and explicit audio switches
also bypass the delay.

The builder rechecks the revision after the reads. It writes all gzip responses
as independent members of one R2 object under `derived/dag/`, then commits
the member offsets and complete revision together in LiveHub. Each cold response
needs one range read. Each lease writes a distinct object so a late builder cannot
overwrite bytes under another generation’s offsets. A failed or superseded
builder cannot publish a partial set. During a
refresh other readers can use the previous complete revision. Without one they
retry. Unchanged roots refresh after 29 days, before the derived-object expiry.

### Worst day for 300 automatic completions

Assume one DAG and one list request per completion, with each recording far
enough apart or at a queue boundary to trigger a rebuild. Each pair needs one
snapshot write. All recordings, marks and duration entries are new.

| Fixture | D1 reads per rebuild plus second request | D1 reads for 300 pairs | R2 writes including speech |
| --- | ---: | ---: | ---: |
| Original shared hash | 7,641 + 1 | 2,292,600 | 1,200 |
| 25,440 distinct hashes | 58,519 + 1 | 17,556,000 | 1,200 |

The R2 total includes 300 audio files, 300 marks files, 300 duration updates
and 300 snapshots. This leaves 300 writes to the 1,500 target and 800 to
saver mode. These projections use local fixtures. Authentication, queue and
counter maintenance, retries, interactive work and other publications are
separate. The cap applies to automatic claims including retries.

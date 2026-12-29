---
type: living_spec
status: current
description: Content identity, manifest ingestion and offline resolution for browser and native readers.
---

# Content replica

### req-rp0001: One content owner

The TypeScript IndexedDB replica MUST own reader content in both native and browser environments. The native scheme must not serve chapter resolution or maintain a separate content database.

- Verified-by: `test:web/src/replica/replica.test.ts::contentFetch in the native shell never hits lvsync://resolve`
- Verified-by: `test:web/src/replica/replica.test.ts::native-sync facade never uses deleted scheme content routes`

### req-rp0002: Manifest compatibility

The manifest protocol is version 1. The client MUST reject a newer protocol before applying it; the manifest carries a root and resource rows with path, hash, kind, bytes and URL. Incompatible protocol changes require a version bump. The server manifest root incorporates the media epoch after audio baking changes it, so a new audio identity can refresh independently of a corpus deploy.

- Verified-by: `test:web/src/replica/replica.test.ts::protocol_version newer than 1 is rejected`
- Verified-by: `test:src/store/jobs.rs::audio_is_recorded_only_for_the_script_and_voice_it_was_made_from`

### req-rp0003: Conditional manifest refresh

Refresh MUST be single-flight, probe /api/root, and fetch /api/dag when the applied root differs (or first boot needs a DAG). An unchanged root or 304 preserves the current replica; a failed refresh does not discard it. A manifest with an unreadable entry, or one without content while a library is stored, MUST be refused: neither says that the library is empty.

- Verified-by: `test:web/src/replica/replica.test.ts::refreshReplicaManifest fetches /api/dag only when /api/root changes`
- Verified-by: `test:web/src/replica/replica.test.ts::refreshReplicaManifest is single-flight and conditional on the applied root`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::a manifest without content, or with an unreadable entry, is not an empty library`

### req-rp0004: An update takes nothing away

A DAG application MUST preserve existing bodies and present/pinned flags for retained hashes, and rewrite no unchanged path or blob row.

It MUST keep no read waiting (req-rp0016): it is planned from the paths and the keys of the stored bodies, without reading a body, and written in short transactions that leave the library whole after each of them. Their order is images, then each chapter with its transcript, units, narration and marks in one step, then the lists together with the texts the library no longer has, then the rest, then the paths that are gone. The last step writes the totals and the root; the in-memory path index follows it, and bodies that nothing names go after that, in short steps as well. From the first step to the last, `root:pending` names the empty root: whoever starts then asks for the manifest again. A step whose rows another tab changed since the plan is not written, and the update is planned anew.

A path whose new body is not stored MUST keep serving the stored one. The path row keeps the served version in `hash` and names the listed one in `next`; the served version moves, and the old body goes, only once the new one is stored. A chapter's text, transcript, units, narration and marks move together, so a chapter is always of one version. A chapter also waits for the images it names and the manifest lists, of its own edition where there are several; the picture it had serves until then, and an older version of the same picture is enough. A chapter that moved keeps its old place until its new one is stored, on a device that downloads the library. A version that is stored completely is taken over before the next manifest is applied, and so is one whose predecessor is no longer stored. Interrupting an update at any point, by a cut network, a closed app or a failed write, leaves every resource that opened before able to open offline.

An image, a transcript or units that the server keeps failing to give MUST NOT hold a chapter's text back for ever. The text is taken over without it once the server refused it (4xx) three times within a day, or once it failed ten times in a row, which takes more than eight hours; and only while the server answers. That needs a library root or manifest from the server since the app started, no failed request after it, and no sign from the shell or the browser that the network is gone: offline, or not yet known, keeps the chapter that is complete. The missing body stays on the list of downloads. A full device is no such failure: it keeps the complete old chapter until there is room. A server lists a transcript and units for markdown only; the replica ignores those that an earlier server lists for HTML chapters.

`root` stays the last complete one while bodies other than audio are outstanding, and `root:pending` records the manifest that is under way. An earlier reader bundle ignores both additions: it finds the served version in `hash`, applies the manifest again, and can be replaced by this one again without loss.

- Verified-by: `test:web/src/replica/interrupted-update.test.ts::an update whose bodies all fail leaves the whole old library readable offline`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::wherever an update stops, every resource opens and a chapter is of one version`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::an update that finishes later replaces everything and leaves nothing behind`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::a chapter that moved within its book opens at its old place until the new one is stored`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::a chapter waits for the images it names, and keeps its old ones until then`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::an image that the server keeps refusing holds its chapter back for three tries`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::an app that starts without a network keeps the chapter whose image was refused before`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::two chapters with the same words wait for the images of their own directory`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::a chapter that moved keeps its old place until its images are here too`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::an HTML chapter is updated although it has no transcript and no units`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::the only readable version of a chapter outlives the next update`
- Verified-by: `test:web/src/replica/local-read.test.ts::a device that downloads nothing by itself gets an update with its images when it is read`
- Verified-by: `test:web/src/replica/local-read.test.ts::one reading is enough to fetch an update with its images, however slowly it is stored`
- Verified-by: `test:web/src/retry-limits.test.ts::nothing waits for an address after three refusals, or ten failures in a row`
- Verified-by: `test:src/http/manifest_tests.rs::an_html_chapter_is_listed_without_a_transcript_or_units`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::a write that fails half-way through an update takes nothing away, and the update is made again`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::a library stored by the previous app opens offline, and then updates safely`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::an update that the previous app left half-way keeps what is stored and completes`
- Verified-by: `test:web/src/replica/interrupted-update.test.ts::the previous app opens the whole library in the middle of an update`
- Verified-by: `test:web/src/replica/replica.test.ts::applyDag present is max(old, incoming) and never clobbers 1`
- Verified-by: `test:web/src/replica/replica.test.ts::applyDag only rewrites blob rows whose metadata changed`
- Verified-by: `test:web/src/replica/replica.test.ts::applyDag rewrites only changed paths and drops removed ones`
- Verified-by: `test:web/src/replica/update-steps.test.ts::an app that closes between any two writes of an update keeps a whole library`
- Verified-by: `test:web/src/replica/update-steps.test.ts::a library that another tab changes under an update ends as the server lists it`
- Verified-by: `test:web/src/replica/update-steps.test.ts::while an update is written, another tab goes on with what it knows`

### req-rp0005: Artwork participates in identity

Covers, backdrops and card backdrops MUST be content-addressed, represented in the deployed catalog identity and enumerated as DAG resources when available. Artwork object URLs follow the hash the path serves, not a persistent URL-keyed artwork side cache.

- Verified-by: `test:src/sync/run.rs::catalog_artwork_changes_deploy_root_without_content_operations`
- Verified-by: `test:src/http/policy_tests.rs::artwork_resource_is_content_addressed_and_book_scoped`
- Verified-by: `test:web/src/replica/replica.test.ts::artwork blob URL is dropped when its replacement is stored`

### req-rp0006: Local reads

A stored manifest body MUST be served without a network request, also when the manifest lists a newer one, and whatever the server does: opening a downloaded chapter waits for no request. A read that asks for fresh content may ask for the listed version first, and gets the stored one after the grace window of the connectivity contract, also when the answer stands still after its headers. A miss resolves the resource URL against the server, returns a successful body even if persistence fails, and retains real remote 4xx responses. Offline misses return 504. After a start without a network, or while the server refuses the session, the shelf, the contents and every downloaded chapter open.

- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve serves a cache hit without network`
- Verified-by: `test:web/src/replica/local-read.test.ts::a server that accepts requests and never answers delays no downloaded chapter`
- Verified-by: `test:web/src/replica/local-read.test.ts::a chapter whose update is listed but not here opens at once in its stored version`
- Verified-by: `test:web/src/replica/local-read.test.ts::a fresh read whose answer stalls gets the stored version after the grace`
- Verified-by: `test:web/src/replica/offline-start.test.ts::the shelf, the contents and every chapter open after a start without a network`
- Verified-by: `test:web/src/replica/offline-start.test.ts::the updated library opens after a start without a network`
- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve miss fetches the absolute URL and puts`
- Verified-by: `test:web/src/replica/replica.test.ts::persist failure after a 200 still returns the body`
- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve preserves a real remote 404`
- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve returns 504 offline and does not hang`

### req-rp0007: Mutable metadata is separate

Resources outside the manifest and rootless list resources MUST use URL-keyed metadata reads, not immutable hash hits. Explicit cache-first reads may return the existing copy immediately; otherwise use the freshness behavior in the connectivity contract.

- Verified-by: `test:web/src/replica/replica.test.ts::a rootless list resource is read url-keyed, so it keeps refreshing`
- Verified-by: `test:web/src/replica/replica.test.ts::url-keyed cacheFirst serves the stored copy without a second fetch`

### req-rp0008: Artwork materialization

Local stored art MUST be usable as an object URL. Concurrent materialization of the same identity shares the result and must not revoke a URL still being produced for that identity.

- Verified-by: `test:web/src/replica/replica.test.ts::cover blob URL helper materializes from a local IDB body`
- Verified-by: `test:web/src/replica/replica.test.ts::concurrent artwork materialization shares one URL and never revokes it`

### req-rp0009: Schema compatibility

Upgrade the replica in place without dropping bodies; older bundles MUST be able to open an already-upgraded compatible database. A replica failure degrades reads to the network.

- Verified-by: `test:web/src/replica/replica.test.ts::a v1 replica upgrades in place and keeps its bodies`
- Verified-by: `test:web/src/replica/replica.test.ts::an older bundle opens a database a newer bundle already upgraded`
- Verified-by: `test:web/src/replica/replica.test.ts::reads degrade to the network when the replica is disabled or IDB breaks`

### req-rp0010: Media identity and placement

Audio metadata MUST retain the DAG identity and byte count without placing audio bodies in IndexedDB. The playback and retention contracts govern native files and browser audio Cache Storage.

- Verified-by: `test:web/src/replica/replica.test.ts::audio metadata put does not increment cachedCount until present flips`
- Verified-by: `test:web/src/pwa.test.ts::audio is served from the shared payload store with offline seeking`

### req-rp0011: Background fill

Every applied manifest, the first of a new device included, MUST start the text/art fill at once, in the order a reader needs the bodies: lists, card backdrops, chapter text, the rest. The fill deduplicates in-flight work, waits after failures as the connectivity contract says, and respects body persistence policy. It stops when the server wants a sign-in and goes on with the session, also with one that only a browser cookie carries. Prefer worker execution with a time-budgeted main-thread fallback.

- Verified-by: `test:web/src/replica/fill.test.ts::the first manifest of a new device starts the downloads at once`
- Verified-by: `test:web/src/replica/fill.test.ts::a refused body is not asked for again until its wait is over`
- Verified-by: `test:web/src/replica/fill.test.ts::downloads go on after a sign-in that only the browser's cookie knows of`
- Verified-by: `test:web/src/replica/replica.test.ts::eager text fill is single-flight and backs off failing hashes`
- Verified-by: `test:web/src/replica/replica.test.ts::missingTextArt omits kinds that must not persist bodies`
- Verified-by: `test:web/src/replica/worker.test.ts::main-thread fallback honors a 16 ms time budget`

### req-rp0012: Speech variants remain distinct

Ready speech variant audio and marks MUST be enumerated with profile-specific synthetic paths and blob URLs, distinct from default chapter audio. A variant must not overwrite the default identity in older or current readers.

- Verified-by: `test:web/src/audio/speech.test.ts::variant DAG entries cannot overwrite default chapter audio`

### req-rp0013: List addresses follow their content

The server MUST derive the manifest hash of a list (`/api/books`, `/api/tree`, `/api/contents/…`, `/api/speech/…`) from what the list says and its URL, so that a new root alone moves no list and a changed book moves its own lists and the shared ones. An address MUST NOT announce more than the server serves: the manifest reloads the catalog that `/api/books` answers from. Clients treat the hash as opaque. Without a deploy root the shelf and the trees have no address.

- Verified-by: `test:src/http/manifest_tests.rs::a_new_root_alone_moves_no_list_address`
- Verified-by: `test:src/http/manifest_tests.rs::a_changed_book_moves_its_own_lists_and_the_shared_ones`
- Verified-by: `test:src/http/manifest_tests.rs::a_changed_speech_default_moves_every_voice_list`
- Verified-by: `test:src/http/manifest_tests.rs::the_shelf_is_served_as_new_as_its_address`
- Verified-by: `test:src/http/manifest_tests.rs::without_a_deploy_root_the_shelf_and_the_trees_have_no_address`

### req-rp0014: Only the body itself is stored

A response MUST be stored under a manifest hash only when it can be that body. Where the hash is a digest of the bytes (marks, assets, artwork) the BLAKE3 digest is checked. Where it is derived (lists, rendered text, transcripts, units) the response must be JSON of the expected shape, which a sign-in page, a portal page or an error document is not. A list is checked by its address: the shelf, the trees, the contents and the voices each have their own shape, also when they are read outside the manifest, and a list of an unknown address must not be an error document.

- Verified-by: `test:web/src/replica/offline-start.test.ts::a page that is not the content is never stored`
- Verified-by: `test:web/src/replica/offline-start.test.ts::an error document never replaces the shelf or the contents`
- Verified-by: `test:web/src/replica/offline-start.test.ts::a list without an address of its own is checked as well`

### req-rp0015: Images of a chapter come from the device

A chapter names its images by path. The reader MUST look the path up in the manifest and show the stored copy, of the shown edition where there are several, without a request, also when another tab stored it: for a path that its index does not have, a tab compares its root with the stored one and reads the index again once when they differ. Only a file the device does not have is asked for at `/api/raw`.

- Verified-by: `test:web/src/replica/offline-start.test.ts::a chapter's images come from this device, with their type`
- Verified-by: `test:web/src/replica/offline-start.test.ts::an image of the shown edition is preferred to another edition's`
- Verified-by: `test:web/src/replica/offline-start.test.ts::an image that another tab updated is found`
- Verified-by: `test:web/src/reader/figures.test.ts::an image at a path that only another tab knows of comes from this device`
- Verified-by: `test:web/src/reader/figures.test.ts::an image of a downloaded chapter comes from this device, without a request`

### req-rp0016: A stored chapter does not wait for the library

Opening a stored chapter MUST take no more than about 300 ms longer while an update is planned, written, taken over or downloaded than without one, for a library of 31,000 bodies, 150 MB and 32,000 paths. No transaction over a store that a reader needs may grow with the library: what reads all of it asks for keys or for pages of rows, not one row at a time, because every step of a cursor is a message between two processes in WebKit. Downloads are stored by one transaction at a time.

A loading reader is never the last word. A read of the stored copy that has no answer after three seconds MUST be made again, and after three more be reported as storage that does not answer (504 with `x-lv-unreadable`), which is not the same as a chapter that is not downloaded. The reader says so and offers a retry, as it does for a chapter that has not loaded after 30 seconds for any reason. An app that started without a replica that was slow to open loads the chapter on screen again once the replica is in use.

`just library-gate` measures this in WebKit with a database on disk, and the iOS Simulator gate has the same story as `large_library`.

- Verified-by: `test:web/src/replica/update-steps.test.ts::no step of an update of a large library keeps a chapter read waiting`
- Verified-by: `test:web/src/replica/update-steps.test.ts::downloads are stored by one transaction at a time, and one that fails takes no other with it`
- Verified-by: `test:web/src/replica/local-read.test.ts::a read that the device's storage leaves unanswered is made again`
- Verified-by: `test:web/src/replica/local-read.test.ts::storage that never answers is not taken for a chapter that is not here`
- Verified-by: `test:web/src/contentLoad.test.ts::chapter fetch does not ask silent storage once more`
- Verified-by: `test:web/src/reader/chapter.test.ts::storage that does not answer is told from a chapter that is not downloaded`
- Verified-by: `test:web/src/reader/navigation.test.ts::a chapter that failed opens by itself once the slow library is in use`

### req-rp0017: Many bodies in one answer

When more than 20 lists are missing, the download worker MUST ask for them in one answer (`/api/pack`). It MUST do the same for a book (`/api/pack/<slug>`) of which more than 20 texts, transcripts and units are missing, unless these are less than a quarter of what the library lists for the book: a pack is always the whole book. What a pack holds is described in [server storage](server-storage.md). Packs come one after the other, the lists first, card backdrops before the books and large images after them.

Each line MUST be checked by itself, against its digest and against the shape of its kind, and only a body that the manifest lists and the device lacks is stored. It is stored as soon as its line is complete, by the same short transactions as any other download, and the transfer waits for the storage. Wherever the answer ends, what arrived before stays. A transfer that stands still for a minute has ended.

A pack is a shortcut and never a condition. What a pack did not bring, for whatever reason, is asked for by its own address in the same batch, and so is a body that failed before. A pack that failed waits like any other address (req-cn0011), but the reader is not told of it. Three packs refused in a row mean a server without packs, and end their use for the batch. The fallback on the main thread asks for no packs, because reading one would hold up the page.

- Verified-by: `test:web/src/replica/packs.test.ts::one answer fills a book, and each body is reported once`
- Verified-by: `test:web/src/replica/packs.test.ts::whatever arrived before the connection broke is kept, at any byte`
- Verified-by: `test:web/src/replica/packs.test.ts::a pack that ends early without an error leaves nothing out`
- Verified-by: `test:web/src/replica/packs.test.ts::a line that is not what it says is not stored from the pack`
- Verified-by: `test:web/src/replica/packs.test.ts::a server without packs is asked for each body instead`
- Verified-by: `test:web/src/replica/packs.test.ts::a session that ended stops the batch, and no body counts as failed`
- Verified-by: `test:web/src/replica/packs.test.ts::a full device stops the transfer`
- Verified-by: `test:web/src/replica/packs.test.ts::without a worker the page asks for no pack`
- Verified-by: `test:web/src/replica/packs.test.ts::a pack is for more than twenty bodies that make up a good part of the book`
- Verified-by: `test:web/src/replica/packs.test.ts::what failed before, and a pack that has to wait, are asked for one by one`
- Verified-by: `test:web/src/replica/packs.test.ts::the way into the books comes first, large pictures last`

`just library-gate` updates a library with 41 packs and holds it to the limits of req-rp0016.

## Known Implementation Deviations

- S01 — A list, a rendered chapter, a transcript and units are named by hashes derived from source and render metadata, so [the check of a downloaded body](../../web/src/replica/body-check.ts) can only tell that the response has the right form, not that it is the listed version.

## Related contracts

- [Cache retention](../domains/cache-retention.md)
- [Connectivity](../domains/connectivity.md)
- [Updates that take nothing away](../decisions/adr-0013-updates-that-take-nothing-away.md)
- [Thin native host decision](../decisions/adr-0005-thin-native-host-idb-replica.md)

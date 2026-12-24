---
type: spec
status: current
description: Directory browsing, global search, dynamic facets and bounded shelf rendering.
---

# Library discovery

The shelf is a directory browser and global discovery surface, not a built-in subject catalog. See [directory-first decision](../decisions/adr-0010-directory-first-global-discovery.md).

### req-gd0001: Directory-first browsing

Named directories use authored names; unfiled titles remain at the root. Directory counts reflect the whole catalog, not the mounted page. User-created nested directories preserve stable breadcrumb IDs across renames; malformed cached ancestry must terminate.

- Verified-by: `test:web/src/libraryDirectories.test.ts::directories use authored names and keep root titles out of named folders`
- Verified-by: `test:web/src/libraryDirectories.test.ts::directory counts include the whole catalog before content pagination`
- Verified-by: `test:web/src/libraryOrganization.test.ts::hierarchy keeps nested siblings together and breadcrumb IDs stable after rename`
- Verified-by: `test:web/src/libraryOrganization.test.ts::cached malformed ancestors terminate instead of trapping navigation`

### req-gd0002: Global discovery scope

Nonempty search spans directories even when entered from a folder. Without search, the selected directory scopes titles; kind, reading state and tag filters combine. Back first clears discovery while retaining the location, then climbs one parent level.

- Verified-by: `test:web/src/library/discovery.test.ts::narrowShelf scopes by directory unless searching, and applies every filter`
- Verified-by: `test:web/src/library/discovery.test.ts::Back leaves discovery first, then climbs one level`

### req-gd0003: Searchable fields

Search catalog title, tags, directory, series/collection, author, description and slug, including a user-assigned folder path. Empty queries do not narrow. All plain tokens must match, regardless of order.

- Verified-by: `test:web/src/librarySearch.test.ts::search covers title, tags, folder, series, author, description, and slug`
- Verified-by: `test:web/src/librarySearch.test.ts::an empty query matches everything without narrowing`
- Verified-by: `test:web/src/librarySearch.test.ts::every plain token is required, in any order`
- Verified-by: `test:web/src/librarySearch.test.ts::a folder name finds the books filed in it`

### req-gd0004: Query language

Support quoted phrases, exclusions and recognized field scopes (`title:`, `author:`, `tag:`, `collection:`, `dir:`); unknown prefixes remain literal. Parse at most eight tokens. Fold case, diacritics and character width without losing original highlight offsets.

- Verified-by: `test:web/src/librarySearch.test.ts::quoted phrases, exclusions, and field scopes`
- Verified-by: `test:web/src/librarySearch.test.ts::diacritics, width, and case fold away`

### req-gd0005: Relevance

Rank exact and prefix matches ahead of infixes; prefer a word start even across field weights. Favor title over description for equivalent matches and contiguous in-order phrases over scattered words. While searching relevance leads the selected shelf sort.

- Verified-by: `test:web/src/librarySearch.test.ts::title matches outrank the same word in a description`
- Verified-by: `test:web/src/librarySearch.test.ts::exact and prefix matches outrank substrings inside a word`
- Verified-by: `test:web/src/librarySearch.test.ts::an in-order phrase beats the same words scattered`
- Verified-by: `test:web/src/librarySearch.test.ts::a word start outranks a word infix even in a stronger field`

### req-gd0006: Approximate matches

Support title initials, bounded typo tolerance and contiguous or character-pair CJK matching. Approximate matches rank below exact matches and yield when exact results are plentiful; do not guess short or numeric typo tokens.

- Verified-by: `test:web/src/librarySearch.test.ts::typos still find the title`
- Verified-by: `test:web/src/librarySearch.test.ts::initials find a title`
- Verified-by: `test:web/src/librarySearch.test.ts::CJK matches contiguously and by character pairs`
- Verified-by: `test:web/src/librarySearch.test.ts::close matches yield once exact results are plentiful`
- Verified-by: `test:web/src/librarySearch.test.ts::typos rank below every exact match, whatever the field`

### req-gd0007: Match explanation

Highlight matches in visible fields using original-string ranges; explain matches in otherwise hidden fields through contextual text.

- Verified-by: `test:web/src/librarySearch.test.ts::highlights cover every visible field that matched`
- Verified-by: `test:web/src/librarySearch.test.ts::matches that hide behind the title explain themselves`

### req-gd0008: Author-owned facets

Derive facets solely from catalog tags: split a valid `facet.value` at the first dot, use Tags for unnamespaced values, and keep authored tag identities. Never infer subject or tags from collections, add an alias map, ship a subject vocabulary or curate collection ordering. Rust and web tag derivation remain compatible.

- Verified-by: `test:web/src/libraryDiscovery.test.ts::catalog tags derive generic facets without aliases or collection inference`
- Verified-by: `test:web/src/libraryDiscovery.test.ts::server-accepted tags derive an intact facet and label`
- Verified-by: `test:web/src/libraryDiscovery.test.ts::collection ordering is locale-aware and has no curated priorities`
- Verified-by: `test:src/tags.rs::tag_fixtures_match_web_facet_derivation`

### req-gd0009: Facet combination

Match OR within a facet and AND across facets. Preview counts must describe adding a candidate to the current selection; avoid repeated per-tag catalog scans. Facets with more than 12 values start folded.

- Verified-by: `test:web/src/libraryDiscovery.test.ts::facet preview counts preserve OR-within and AND-across semantics`
- Verified-by: `test:web/src/libraryDiscovery.test.ts::large sparse facet counts read each book's tags once`
- Verified-by: `test:web/src/libraryDiscovery.test.ts::tag matching is OR within facets and AND across facets`
- Verified-by: `test:web/src/libraryDiscovery.test.ts::only large facets start folded in the filter sheet`

### req-gd0010: Continue eligibility

At the idle root, Continue shows the latest unfinished rendition per title, ordered by most recent progress; exclude unopened and removed titles. Document collections remain resumable at their end.

- Verified-by: `test:web/src/libraryHome.test.ts::Home resumes each latest unfinished rendition and excludes unopened and removed titles`
- Verified-by: `test:web/src/libraryHome.test.ts::documents remain resumable at the end of a document collection`

### req-gd0011: Continue pagination

Start Continue at four titles. Show all expands the limit to 40, load more adds 40, and show less restores four. The count reflects all eligible titles.

### req-gd0012: Bounded shelf mounting

Ordinary list pages start at 40 rows and expand in increments of 40. Mount at most eight list rows at first for a new position key; add up to eight after each pair of animation frames until the requested page is mounted. Cancel stale scheduled work and restore saved scroll when retained rows exist. This budget applies to the main list, not every Continue or directory row.

### req-gd0013: Sort and reading state

Support change recency (creation fallback), addition, locale-aware name and last opened. Reading state uses the furthest rendition.

- Verified-by: `test:web/src/library/discovery.test.ts::sortShelf orders by content change, addition, name and last opened`
- Verified-by: `test:web/src/libraryDiscovery.test.ts::reading state uses the furthest rendition`

### req-gd0014: Phone search editing

Keep search in one toolbar row. While focused on a phone, expand the editing field and give it clear and keyboard-dismiss actions; restore shelf actions when it blurs. End editing when an open keyboard is gone, judged by the visible height growing back: the layout viewport may follow the keyboard later, and that alone must not take the focus. Defer discovery updates until IME composition commits.

- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`
- Verified-by: `test:web/src/library/library.test.tsx::the search keeps its focus when the layout viewport follows the keyboard`
- Verified-by: `test:web/src/library/library.test.tsx::the search loses its focus once a keyboard that was open is gone`

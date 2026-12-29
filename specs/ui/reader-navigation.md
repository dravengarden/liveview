---
type: spec
status: current
description: Location, chapter loading, Contents and return navigation contracts.
---

# Reader navigation

The browse and reader layers share a location policy implemented in `web/src/reader/`. The [playback surfaces](playback-surfaces.md) own the transport, not the reader history.

### req-rn0001: Deep links

Encode the document path and optional language and rendition as separate hash tokens. Pin the selected language; omit the rendition token when it is the declared default or the book is not known.

- Verified-by: `test:web/src/reader/location.test.ts::reader hash encodes the path so separators never collide`
- Verified-by: `test:web/src/reader/location.test.ts::parseHash inverts buildHash and tolerates missing or empty tokens`
- Verified-by: `test:web/src/reader/location.test.ts::hashTokens always pins the language and omits only the default rendition`

### req-rn0002: Resume on this device

Save the current location locally for a hash-less relaunch; clear it on returning to the shelf. A stored location must have a nonempty path. Chapter scroll progress is restored separately.

- Verified-by: `test:web/src/reader/location.test.ts::parseResume accepts only a stored location with a path`

### req-rn0003: Book entry

Choose an offered explicit rendition, then the remembered rendition, then the declared default or first offered rendition. Prefer the remembered offered edition, then the UI language if offered, then the rendition default. A deep link uses its explicit language and an offered rendition token; otherwise derive defaults. Text resume ignores audio rows and entries from other books.

- Verified-by: `test:web/src/reader/entry.test.ts::defaultRendition resolves the declared default, else the first offered`
- Verified-by: `test:web/src/reader/entry.test.ts::resolveRendition: explicit request, then remembered, then default`
- Verified-by: `test:web/src/reader/entry.test.ts::editions: the UI language wins when offered, else the rendition default`
- Verified-by: `test:web/src/reader/entry.test.ts::hash deep links honour explicit tokens and fall back to book defaults`
- Verified-by: `test:web/src/reader/entry.test.ts::resumeTextPath skips audio rows and other books`

### req-rn0004: Layered history and Contents

History is determined by the navigation source, not the target path. Shelf entry, links, previous/next chapter pager, language switch and jump to playing push entries. Contents replaces within the reader (pushes if entering from the shelf), so lateral Contents selection adds no Back step. Rendition switches, missing-path redirects and engine advancement replace.

- Verified-by: `test:web/src/reader/history.test.ts::history policy matches the reader's layered back behaviour`
- Verified-by: `test:web/src/reader/history.test.ts::a session of navigations leaves the expected stack`

### req-rn0005: Chapter outcomes

Only the most recent navigation may apply an asynchronous chapter result. A genuine online 404 may redirect to a different first chapter of the same book/rendition; offline and transient failures must surface errors rather than redirect. An untranslated fallback reports the served edition without changing the selected edition.

- Verified-by: `test:web/src/reader/chapter.test.ts::a loaded chapter reports an untranslated fallback edition`
- Verified-by: `test:web/src/reader/chapter.test.ts::an online 404 redirects to the first chapter unless it is the same path`
- Verified-by: `test:web/src/reader/chapter.test.ts::offline or transient failures never redirect`
- Verified-by: `test:web/src/reader/chapter.test.ts::a superseded request reports stale at every await`

The page on screen and its text belong together. A deep link, Back or Forward leaves the current page unchanged until the next one can show, then changes path, language and rendition at once; narration that advances meanwhile does not undo it. Opening an audiobook drops the text read before it, so a text chapter opened from there shows the loading placeholder until its own text has arrived, never another chapter's. Between two text chapters the previous one stays until the next has loaded. Contents and server progress may delay the page only for the grace of [stale metadata](../domains/connectivity.md).

- Verified-by: `test:web/src/reader/navigation.test.ts::a text chapter opened from an audiobook never shows the text read before it`
- Verified-by: `test:web/src/reader/navigation.test.ts::Back from an audiobook keeps its page until the text chapter's own can show`
- Verified-by: `test:web/src/reader/navigation.test.ts::Back to an audiobook changes page and rendition together`
- Verified-by: `test:web/src/reader/navigation.test.ts::a server that does not answer for the position or the contents delays Back only briefly`

### req-rn0006: Offline recovery

When a chapter failed because it was unavailable offline, retry the current location when connectivity returns; no manual retry is required.

### req-rn0007: Shelf transitions

On native, capture the shelf before entering the reader; on return show the snapshot first and release after two painted frames. Outside the native shell return without the frame wait.

The native shell intercepts touches only from the return until the shelf reports that it has painted, or until 1.2 seconds have passed: before that the snapshot may differ from the live shelf. The fade that follows MUST NOT delay a touch, and nothing left over from an earlier return may change a later one.

- Verified-by: `test:web/src/reader/shelfTransition.test.ts::entering a book captures the shelf before the route commits`
- Verified-by: `test:web/src/reader/shelfTransition.test.ts::returning shows the snapshot first and releases it after two painted frames`
- Verified-by: `test:web/src/reader/shelfTransition.test.ts::off the native shell the return commits without waiting for frames`
- Verified-by: `test:web/src/reader/navigation.test.ts::the native shell learns that the shelf has painted after a return`

The touch rule is verified by the Swift model test `app/src-tauri/tests/snapshot-hold.swift` and, in the real app, by `shelf_return` and `tap_window` of the [iOS Simulator gate](../../tools/ios-gate/README.md).

### req-rn0008: Source anchors

Narration units carry the one-based source block line. The renderer emits `data-sourcepos`; in-place highlighting looks up its start-line prefix before falling back to client-numbered `data-blk` for older content. If neither is present, there is no block anchor. Preserve source anchors when replacing rendered Mermaid blocks.

- Verified-by: `test:src/content/spoken.rs::units_carry_block_source_line_for_anchoring`

### req-rn0009: Progress isolation

An older server scroll row must not overwrite a newer local position. That holds across a relaunch: the device keeps its latest positions, and a chapter it has no position for waits briefly for the server's row instead of trusting the local copy.

Showing a chapter is not reading it: only a scroll away from where the page was put is a position, on this device and on the server. Leaving a chapter, restoring its position, or scrolling the previous text while the next one loads writes none.

Every way of opening a text chapter, from the shelf and Contents too, asks the server for its position. A tap never waits for the answer, and no other way waits longer than the grace in req-rn0005. The server's row may come long after the chapter has opened. If it is newer than what this device knows, its own position included, it is still restored, however late within the request's limit, while the reader has not moved in it. Once the reader has moved, no arriving row moves the page. Which position is kept follows the one rule between devices, the same here and on the server: the row with the latest write time wins. When the request fails, the reader's first scroll is saved as usual.

- Verified-by: `test:web/src/scrollCache.test.ts::server rows never regress a newer local scroll position`
- Verified-by: `test:web/src/scrollCache.test.ts::a stale local copy never regresses a row the server just delivered`
- Verified-by: `test:web/src/reader/progress-client.test.ts::a relaunch reopens a chapter where this device left it, not where older rows say`
- Verified-by: `test:web/src/reader/progress-client.test.ts::a chapter without a position from this device is restored from the server's row`
- Verified-by: `test:web/src/reader/progress-client.test.ts::the server's row still arrives after the local copy had to answer`
- Verified-by: `test:web/src/reader/late-position.test.ts::opening a chapter writes no position while the server's comes late`
- Verified-by: `test:web/src/reader/late-position.test.ts::a position that comes late is restored when the reader has not moved`
- Verified-by: `test:web/src/reader/late-position.test.ts::a position that comes late replaces the one of an older local copy`
- Verified-by: `test:web/src/reader/late-position.test.ts::a position that comes late does not move a reader who has read on`
- Verified-by: `test:web/src/reader/late-position.test.ts::a position that comes between a gesture and its scroll does not undo it`
- Verified-by: `test:web/src/reader/late-position.test.ts::a tap that scrolls nothing only delays the position`
- Verified-by: `test:web/src/reader/late-position.test.ts::a request that fails late leaves the first scroll to be saved`
- Verified-by: `test:web/src/reader/late-position.test.ts::a newer position from another device wins without moving the reader`
- Verified-by: `test:web/src/reader/late-position.test.ts::scrolling the previous text is not a position in the next chapter`
- Verified-by: `test:web/src/reader/late-position.test.ts::this device's own position is restored at once and stays`
- Verified-by: `test:web/src/reader/late-position.test.ts::a chapter opened by a tap goes to where another device has read on`
- Verified-by: `test:web/src/reader/late-position.test.ts::a chapter opened by a tap stays where this device read last`
- Verified-by: `test:web/src/reader/late-position.test.ts::a slow answer to a tap neither moves the reader nor is overwritten by leaving`
- Verified-by: `test:web/src/reader/late-position.test.ts::a chapter opened by a tap offline keeps its position and syncs it later`

### req-rn0010: Contents selection and reveal

Contents uses the selected edition's chapter title, falling back to the default
name. Directory rows expand or collapse; chapter rows select the chapter.
Navigation selection marks the viewed chapter only, independently of the
playing chapter's marker. Reveal the playing chapter when present, otherwise
the viewed chapter, expanding its ancestors when focus changes. Offline
unavailable rows are dimmed, not removed.

### req-rn0011: Links to a section

A link to another chapter that names a section, `other.md#section`, opens the chapter at that section, also when its name is percent-encoded, and without a network when the chapter is downloaded. A link to a section of the chapter on the page only scrolls. While the chapter settles, the page stays at the section; neither the saved position nor one that arrives from the server takes the reader away until they have moved. The section is a place the page was put, not a position (req-rn0009), and belongs to that one move: the URL does not carry it, and Back, Forward and a relaunch restore the saved position. A section that the chapter does not have opens it as a link without one does. Read-along that is following keeps the scroll.

- Verified-by: `test:web/src/reader/reader.test.tsx::document links resolve against the chapter that contains them`
- Verified-by: `test:web/src/reader/section-links.test.ts::a link to a section opens a downloaded chapter there without a network`
- Verified-by: `test:web/src/reader/section-links.test.ts::a link to a section with a Chinese name opens the chapter there`
- Verified-by: `test:web/src/reader/section-links.test.ts::a link without a section, or to one that is gone, opens where the reader left off`
- Verified-by: `test:web/src/reader/section-links.test.ts::a link to a section of its own chapter only scrolls`
- Verified-by: `test:web/src/reader/section-links.test.ts::the page stays at the section while the chapter settles, until the reader moves on`

### req-rn0012: Back to the top

A tap on the status bar MUST take the page in front to its top: a chapter in text or audio, the shelf, a document, or the open Contents. The page in front is the outermost element that scrolls around the middle of the screen. A page behind it keeps its position. While a sheet or a dialog is open nothing moves, neither its content nor the page behind. A page at its top, or one that does not scroll, takes no notice.

The tap comes from the native shell (req-nh0009), or as a touch on a strip under the status bar where the system lets it through, as in an installed web app. When both report the same tap, the page scrolls once.

It counts as the reader's own scroll, and so does the button that goes to the top: the new position is saved, one that is still being restored is given up, and narration goes on but stops moving the page until the reader follows it again. With Reduce Motion the page is at its top at once.

- Verified-by: `test:web/src/reader/status-bar-scroll.test.ts::a tap that the strip and the native shell both report scrolls once`
- Verified-by: `test:web/src/reader/status-bar-scroll.test.ts::a page behind a sheet or a dialog stays where it is`
- Verified-by: `test:web/src/reader/status-bar-scroll.test.ts::the content of a dialog stays where it is`
- Verified-by: `test:web/src/reader/status-bar-scroll.test.ts::a page at its top, or one that does not scroll, hears nothing of a tap`
- Verified-by: `test:web/src/reader/status-bar-scroll.test.ts::with reduced motion the page is at its top at once`
- Verified-by: `test:web/src/reader/status-bar-scroll.test.ts::the new position is saved as the reader's own`
- Verified-by: `test:web/src/reader/status-bar-scroll.test.ts::read-along that follows the voice lets the page go`
- Verified-by: `test:web/src/playback/surfaces.test.tsx::a return to the top stops following the voice, as the reader's own scroll does`

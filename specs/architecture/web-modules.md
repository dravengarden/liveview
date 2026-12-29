---
type: spec
status: current
description: Layers, composition, state bridging, playback commands and stories for the web reader sources.
---

# Web modules

The web reader is written in [Construct](https://github.com/dravengarden/construct)'s layered format: state and effects live in Models over Services, components are Views that only take props, and a Connector joins the two. A component that owns real DOM behaviour, such as a sheet, is a Frame.

The complete example to copy is the connection banner, `web/src/app/connection.*`.

## Layers

| Module | Holds | May import |
|---|---|---|
| `x.domain.ts` | Types and pure rules | Domain |
| `x.service.ts` | Context tags, their interfaces, tagged errors | Domain |
| `x.live.ts` | The production Layer; imported only by `main.tsx` | Domain, any Service, plain modules |
| `x.fixtures.ts` | Layers for stories and tests | Domain, any Service |
| `x.model.ts` | Atoms on the one `AppRuntime` | Domain, any Service, the runtime |
| `x.connector.tsx` | Atoms to props, and nothing else | any Model, View, Frame, Domain |
| `x.frame.tsx` | Props and slots to focus, gestures, measurement, portals and React context | Frame, View, Domain types, plain modules without network or storage |
| `x.view.tsx` | Props to markup | View, Domain types |

Directories are features: `account`, `library`, `reader`, `playback`, `settings`, `sync`, `app` (composition and app-wide status), plus `ui` (primitive Views), `shell` (the Frames: sheets, dock, navigation, lightbox) and `i18n`. A plain module without a suffix may support any layer, but it is checked as part of every layer that imports it.

These consequences are easy to trip over:

- **A Connector cannot import a Connector**, not even through a barrel. Give the outer one a slot (a `ReactNode` or a function returning one) and fill it in `App.tsx`. Connectors of one screen may also share a file.
- **A Model cannot import a Model.** It reads another feature's state from that feature's Service with its own `storeAtom`; the store stays the only owner, so both atoms change together. A Connector may read the Models of several features.
- **A Fixture cannot import a Fixture.** It may provide any feature's Service. A story composes the fixtures of several features with `composeFixtures`.
- **A View cannot import a Frame.** The Connector places the View in a slot of the Frame, or the outer component is a Frame itself.
- **A Frame keeps only DOM state**, such as the drag offset, or that its own drawer is open. What another part of the app needs, or what is stored, belongs in a Model: the collapsed contents sidebar is a preference that reaches `NavShell` as `collapsed` and `onCollapsedChange`.
- **Live is thin.** Tests may not import it, so put the behaviour in a plain module (`settings/device-preferences.ts`) and let `x.live.ts` wrap it in a Layer. A feature has one Live file exporting one merged Layer. A Layer may be built from other features' Services, as the shelf's is; `main.tsx` provides them.
- **Tagged errors are declared in the Service**, because Domain modules here do not import Effect.

`app-runtime.ts` and `main.tsx` include every feature's `FeatureServices` type and `FeatureLive` layer. Adding a Service edits only the feature's own two files.

## Composition

`App.tsx` is the composition root: it places every surface and fills every slot, and holds no state, effect or subscription. Its slots are module constants, because a new function renders what it returns.

- The Connectors in `app/` decide what is on screen. `frame` shows the shelf or the open book, `reader-stage` arranges the open book in the navigation shell.
- Work that lasts as long as the app (sessions, watches, the live connection, audio downloads) is an atom in the Model of its feature. `app/background.connector.tsx` mounts them all and renders nothing.

Two components have no layer. `web/unlayered.json` records them with the reason:

- `App.tsx` imports the Connectors of every feature, which no layer may do.
- `audio/player.tsx` is the playback engine. It is a React component because the `<audio>` element and the order of its effects are its lifecycle. It renders no surface; `playback/engine-bridge.ts` publishes its committed state to the Playback service, and nothing else reads it.

### req-wm0010: The root stays still

The composition root, the frame, the mounted shelf and the reader's bar MUST NOT render on a playback clock tick, on audio generation progress or on scrolling. The shelf MUST stay mounted, without layout or paint, behind an open book.

- Verified-by: `test:web/src/reader/renders.test.tsx::the root renders neither for the clock, nor for generation progress, nor for scrolling`

### req-wm0001: Domain modules are plain

A `*.domain.ts` module MUST import only other domain modules, or the package entry `liveview-renderer/expression`, and MUST NOT use a UI framework, the network, browser storage or the DOM. Effects belong to the sibling module that calls the rules. The tests of the package hold its entry to the same rule: no other package, no React and no browser interface.

- Verified-by: `test:web/src/moduleBoundaries.test.ts::domain modules import only domain modules and perform no I/O`
- Verified-by: `test:renderer/test/boundaries.test.ts::the source imports only itself and declared public packages`
- Verified-by: `test:web/src/moduleBoundaries.test.ts::the boundary checks detect each kind of violation`

### req-wm0002: Imports are acyclic

Local imports under `web/src/` MUST NOT form a cycle. Type-only, re-exported and dynamic imports count, because a type alone would otherwise couple a layer to the module that declares it.

- Verified-by: `test:web/src/moduleBoundaries.test.ts::web sources have no import cycles, type-only imports included`
- Verified-by: `test:web/src/moduleBoundaries.test.ts::the boundary checks detect each kind of violation`

### req-wm0003: Layers are enforced

`construct-authoring` MUST pass over `web/src/` with no diagnostic outside `web/authoring-baseline.json`, and a component file other than `main.tsx`, stories and tests MUST name its layer unless `web/unlayered.json` records why it has none. The baseline is empty and stays empty. `just check` runs the checker; `bun run authoring --update` from `web/` drops records of files that are gone.

- Verified-by: `check:check`

### req-wm0004: One owner per state

State held outside Effect (a `persisted` or `mirroredStore` store, a socket status, the engine) MUST keep its single owner. The Service exposes it as a `ReadableStore` or `Store`; the Model turns it into an atom with `storeAtom` or `writableStoreAtom` from `app/store-atom.ts`. Never copy the value into `Atom.make` or component state.

The atom reads the store on first use, follows its synchronous notifications and writes through it. Every reader of the store therefore updates in the same commit. A value computed from several stores outside a Model is a `derivedStore` (`library/shelf-data.ts`), not a copy.

| Existing state | Service member | Model |
|---|---|---|
| `persisted`, `mirroredStore` | the store itself | `writableStoreAtom` |
| Module variable with listeners | hold it in a `memoryStore`, expose it as `ReadableStore` | `storeAtom` |
| `createSignal` event | the state the event announces, as a `ReadableStore`; the event itself as a `Stream` | `storeAtom`, or `persistent(AppRuntime.atom(trackedStream(…, true)))` |
| State of the playback engine | the engine publishes each commit in a layout effect (`playback/engine-bridge.ts`) | `storeAtom` |
| Request or other async work | an `Effect` | `AppRuntime.atom(tracked(…))` or `AppRuntime.fn` |
| Work that runs while something is mounted | a `Watch`, or a scoped `Effect` | `whileMounted`, or `persistent(AppRuntime.atom(tracked(…, true)))` |

- Verified-by: `test:web/src/app/store-atom.test.tsx::a store-backed atom has its value on the first read and writes through to the store`
- Verified-by: `test:web/src/app/store-atom.test.tsx::a derived atom stays quiet while its result is unchanged`
- Verified-by: `test:web/src/app/store-atom.test.tsx::code on the store and code on the atom update in one commit, without tearing`

### req-wm0005: The first paint is complete

Live layers and Fixtures MUST be acquired synchronously (`Layer.succeed`, `Layer.sync`), so stored language, theme, font and layout are in the first paint. Slow work belongs in a method's Effect. A read that would have to wait throws; it never shows a default first.

- Verified-by: `test:web/src/settings/settings.test.ts::stored preferences are there on the first read, in their original formats`
- Verified-by: `test:web/src/app/store-atom.test.tsx::a missing service or a late layer fails the read instead of showing a default`

### req-wm0006: Playback commands run in the tap

A Connector MUST call the functions in the `playbackCommands` atom directly from its event handler. iOS starts audio only inside the task of the tap. `AppRuntime.fn` runs synchronously only while its atom is mounted and every layer is built, which is no guarantee, so it must not carry playback commands.

- Verified-by: `test:web/src/playback/playback.test.tsx::a tap in a Connector reaches the audio element's play() in the same task`
- Verified-by: `test:web/src/playback/playback.test.tsx::a command without an engine fails loudly`

### req-wm0007: Playback state is split by rate of change

`playbackTransport`, `playbackReadAlong`, `playbackPreparation` and `playbackClock` MUST notify independently (see [clock subscriptions](../ui/playback-surfaces.md)). Read the clock only where the moving value is on screen. For one field of the transport, pass a selector: `useAtomValue(playbackTransport, (p) => p.playing)`.

- Verified-by: `test:web/src/playback/playback.test.tsx::each playback atom wakes only its own readers`
- Verified-by: `test:web/src/playback/playback.test.tsx::the engine's clock is followed only while something reads it`

### req-wm0008: Views receive finished strings

A Connector reads `const { t } = useAtomValue(i18n)` and passes text, never keys or `t`, to its View. `useI18n()` serves the playback engine, from the same atom. A language switch completes inside the tap.

- Verified-by: `test:web/src/i18n/i18n.test.tsx::useI18n and the i18n atom share one state from the first paint through a switch`
- Verified-by: `test:web/src/i18n/i18n.test.tsx::lookup fills placeholders and falls back to English, then to the key`

### req-wm0009: Development tools stay out of production

Stories, Fixtures and every Construct package except `@construct/runtime` MUST NOT reach a production bundle; the build fails if one does. Effect, the atom binding and `@construct/runtime` resolve to one copy.

- Verified-by: `test:web/scripts/production-boundary.test.ts::the production build rejects stories, fixtures and Construct's development packages`

### req-wm0011: Every story renders

`just stories`, part of `just verify`, MUST build the site of the stories and render every story in the pinned Chromium of the development shell, on each device that a `x.canvas.ts` declares for it. A render, uncaught or console error, a failed play function, a missing Service, or a story that shows nothing without the tag `renders-nothing` MUST fail it. A story that has the tag and shows something fails too.

- Verified-by: `check:stories`

## Stories and tests

Run `just stories-dev`. Each Connector and Frame gets a `scene()` story for the normal, empty, huge and failure cases, with a Fixture for each, and a `x.canvas.ts` that lays them out. Import the preview by its relative path, such as `../../.construct/preview.tsx`, because Construct accepts no alias there; it already provides English, Chinese and `Verbose` strings.

- Prefer `valueFixture`. A story can replace a value from the preview, but not one built with `effectFixture`.
- Test rules as plain functions, Models through `seededRegistry(layer)`, and Views with `renderToStaticMarkup`. Use `withDocument` only when commits or events are the subject, and import React DOM inside it.
- A story provides every Service its Connector reads. After changing a Service's members or a Connector's Models, run `just stories`; to render one story again, run `bun run stories:check --chromium "$CHROMIUM" --story <id>` from `web/`.
- The check reads the devices from the Frames in `x.canvas.ts`. Declare a phone unless the story never appears on one, and also `desktop-1280` (or a tablet) where that layout differs. A story in no Canvas is rendered only in a 1280 × 800 window.
- The check reads a Canvas without running it: import each story by name (not `import * as`), and write the device and the other Frame options as literals.
- A story that shows nothing on purpose on all its devices, such as a closed prompt or an empty file, has `tags: ["scene", "renders-nothing"]`. If it shows something at another width, declare that device instead.
- A story about a Frame mounts it directly, with `emptyFixture()` when its slots need no Service. A decorator keeps what the owner would keep, such as whether the sheet is open. Use `ShellLabelsConnector` around it only when the story is about translated strings.
- Construct reads every module that a Canvas reaches. Give `scene()` named arguments rather than a spread, and name a font file in CSS by its package (`@fontsource/…`), not by a path through `node_modules`.
- On Hawk, `construct check <file>.canvas.ts --offline` tells whether Construct can open a Canvas. Run it for every Canvas before design work; `just verify` does not cover it.
- When a file moves, a source-reading test follows its path. Its assertions stay.

### req-wm0012: Offline renderer entry

`web/worker` MUST bundle separately from the browser reader. Its JSON lines
carry source, language and optional resource hashes to the renderer. Only the
host chooses the catalog. The worker MUST render from those inputs without
fetching resources or reading document paths. See the
[worker protocol](../../renderer/README.md#offline-worker).

The publisher build also produces a browser module and offline CSS with
embedded fonts. These resources MUST remain addressable independently of the
currently installed reader. The client module records the renderer bundle
digest so an engine change invalidates the publish cache.

### req-wm0013: Stored renderer chapters

The reader MUST use the published HTML only when the device holds the body,
its script and its styles. A missing picture MUST leave its alternative text
and reserve its known dimensions. Such a chapter is readable but incomplete.
Downloads MUST give text and renderer files priority over pictures.
The reader MUST keep a complete chapter through a
failed update. Older clients still find the legacy text path. The replica
checks the digest on download and the host checks executable bytes again
before loading a module. A chapter uses the renderer's CSS and client from
its own publication. Opening it MUST NOT fetch the optional block index or
run legacy enrichment.

The displayed chapter MUST own its edition, position and read-along target
until the replacement body commits. Save pending progress against the
outgoing layout before removing either representation. Conversion
and persistence of scroll shares MUST wait for final block heights. Back owns
navigation until the restored page arrives, even if narration advances.
Retries MUST keep the linked section. When following narration across
a chapter change, the new page MUST start at the top until the spoken
place is known. The previous offset is never progress on the new page.
The reader MUST retain scroll share alongside local block positions and
announce a navigation target before locating it inside a component. Changing
controls persists their values by chapter revision and block. A recording
whose units cannot be located continues without an invented highlight.

A stored chapter change at 390 px MUST have a laid-out first view within
100 ms in WebKit and Chromium. Deferred work MUST preserve the visible
block offset, retain searchable text and navigation targets in document
order, and finish before printing.

Only a version 2 chapter may prefer a published recording over ordinary
speech. Both sound and bundle MUST follow the audio download policy.
The browser MUST test support against the audio formats in the library.

The web or native transport owns time. Only playback on a stored page
with a bundle loads the follower. It MUST release the previous binding
when the page goes away, respect manual scrolling and allow the existing
follow control to restore tracking. An incompatible bundle MUST NOT stop
the recording.

- Verified-by: `test:web/src/replica/document.test.ts::a published bundle travels with audio and never with the text fill`
- Verified-by: `test:web/src/replica/document.test.ts::the available library formats determine browser download support`
- Verified-by: `test:web/src/replica/document.test.ts::a small quota keeps both versions of text and their renderer before pictures`
- Verified-by: `test:web/src/reader/article-host.test.ts::a saved share is converted only at the final height`
- Verified-by: `test:web/src/reader/navigation.test.ts::Back owns navigation until a stored page replaces the narrated page`
- Verified-by: `test:web/src/playback/narration.test.ts::a narration follows the external clock through pause, redraw and disposal`
- Verified-by: `test:web/src/replica/document.test.ts::a partial chapter keeps every previous dependency through a restart and rollback`
- Verified-by: `test:web/src/reader/places.test.ts::convert a scroll share once and follow the nearest surviving block after an edit`
- Verified-by: `check:library-gate`

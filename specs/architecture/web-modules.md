---
type: spec
status: current
description: Layers, state bridging, playback commands, Storybook and file ownership for the web reader sources.
---

# Web modules

The web reader is written in [Construct](https://github.com/dravengarden/construct)'s layered format: state and effects live in Models over Services, components are Views that only take props, and a Connector joins the two. Code written before that keeps working beside it and moves over feature by feature.

The complete example to copy is the connection banner, `web/src/app/connection.*`.

## Layers

| Module | Holds | May import |
|---|---|---|
| `x.domain.ts` | Types and pure rules | Domain |
| `x.service.ts` | Context tags, their interfaces, tagged errors | Domain |
| `x.live.ts` | The production Layer; imported only by `main.tsx` | Domain, Service, plain modules |
| `x.fixtures.ts` | Layers for stories and tests | Domain, Service |
| `x.model.ts` | Atoms on the one `AppRuntime` | Domain, Service |
| `x.connector.tsx` | Atoms to props, and nothing else | Model, View, Domain |
| `x.view.tsx` | Props to markup | View, Domain types |

Directories are features: `library`, `reader`, `playback`, `settings`, `sync`, `app` (composition and app-wide status), plus `ui` (primitive Views), `shell` (frames, sheets, navigation) and `i18n`. A plain module without a suffix may support any layer, but it is checked as part of every layer that imports it.

Three consequences are easy to trip over:

- **A Connector cannot import a Connector**, not even through a barrel. Give the View a slot (`ReactNode` prop) and fill it where the screens are composed, in `App.tsx`. Connectors of one screen may also share a file.
- **Live is thin.** Tests may not import it, so put the behaviour in a plain module (`settings/device-preferences.ts`) and let `x.live.ts` wrap it in a Layer. A feature has one Live file exporting one merged Layer.
- **Tagged errors are declared in the Service**, because Domain modules here do not import Effect.

`app-runtime.ts` and `main.tsx` already include every feature's `FeatureServices` type and `FeatureLive` layer. Adding a Service edits only the feature's own two files.

### req-wm0001: Domain modules are plain

A `*.domain.ts` module MUST import only other domain modules and MUST NOT use a UI framework, the network, browser storage or the DOM. Effects belong to the sibling module that calls the rules.

- Verified-by: `test:web/src/moduleBoundaries.test.ts::domain modules import only domain modules and perform no I/O`
- Verified-by: `test:web/src/moduleBoundaries.test.ts::the boundary checks detect each kind of violation`

### req-wm0002: Imports are acyclic

Local imports under `web/src/` MUST NOT form a cycle. Type-only, re-exported and dynamic imports count, because a type alone would otherwise couple a layer to the module that declares it.

- Verified-by: `test:web/src/moduleBoundaries.test.ts::web sources have no import cycles, type-only imports included`
- Verified-by: `test:web/src/moduleBoundaries.test.ts::the boundary checks detect each kind of violation`

### req-wm0003: Layers are enforced

`construct-authoring` MUST pass over `web/src/` with no diagnostic outside `web/authoring-baseline.json`, and a component file MUST name its layer unless `web/unsuffixed-tsx.json` lists it. Both files only shrink: after a fix, run `bunx construct-authoring … --update` or `bun scripts/check-tsx-modules.ts --update` from `web/`. `just check` runs both.

- Verified-by: `test:web/scripts/check-tsx-modules.test.ts::a new component must name its layer and the legacy list only shrinks`

### req-wm0004: One owner per state

State held outside Effect (a `persisted` or `mirroredStore` store, a socket status, the engine) MUST keep its single owner. The Service exposes it as a `ReadableStore` or `Store`; the Model turns it into an atom with `storeAtom` or `writableStoreAtom` from `app/store-atom.ts`. Never copy the value into `Atom.make` or component state.

The atom reads the store on first use, follows its synchronous notifications and writes through it. Old code on `useStore` and new code on the atom therefore update in the same commit.

| Existing state | Service member | Model |
|---|---|---|
| `persisted`, `mirroredStore` | the store itself | `writableStoreAtom` |
| Module variable with listeners | hold it in a `memoryStore`, expose it as `ReadableStore` | `storeAtom` |
| `createSignal` event | the state the event announces, as a `ReadableStore`; the event itself as a `Stream` | `storeAtom`, or `persistent(AppRuntime.atom(trackedStream(…, true)))` |
| React context | the provider publishes its committed value in a layout effect (`playback/engine-bridge.ts`) | `storeAtom` |
| Request or other async work | an `Effect` | `AppRuntime.atom(tracked(…))` or `AppRuntime.fn` |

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

A Connector reads `const { t } = useAtomValue(i18n)` and passes text, never keys or `t`, to its View. `useI18n()` serves code that is not split yet, from the same atom. A language switch completes inside the tap.

- Verified-by: `test:web/src/i18n/i18n.test.tsx::useI18n and the i18n atom share one state from the first paint through a switch`
- Verified-by: `test:web/src/i18n/i18n.test.tsx::lookup fills placeholders and falls back to English, then to the key`

### req-wm0009: Development tools stay out of production

Storybook, Fixtures and every Construct package except `@construct/runtime` MUST NOT reach a production bundle; the build fails if one does. Effect, the atom binding and `@construct/runtime` resolve to one copy.

- Verified-by: `test:web/scripts/production-boundary.test.ts::the production build rejects Storybook, fixtures and Construct's development packages`

## Stories and tests

Run `just storybook`. Each Connector gets Fixtures for the normal, empty, huge and failure cases, a `scene()` story for each, and a `x.canvas.ts` that lays them out. Import the preview as `#storybook/preview.tsx`; it already provides English, Chinese and `Verbose` strings.

- Prefer `valueFixture`. A story can replace a value from the preview, but not one built with `effectFixture`.
- Test rules as plain functions, Models through `seededRegistry(layer)`, and Views with `renderToStaticMarkup`. Use `withDocument` only when commits or events are the subject, and import React DOM inside it.
- When a file moves, a source-reading test follows its path. Its assertions stay.

## Ownership during the migration

Four executors work in parallel. Each owns the paths below, including the `*.test.*` file next to each one, and creates new files only in its feature directory. A path owned by someone else is read-only.

| Owner | Feature directories | Existing files, relative to `web/src/` |
|---|---|---|
| Library | `library/` | `components/`: `Landing`, `LibraryOrganizer`, `SearchHighlight`, `ShelfCard`; `hooks/`: `useCollapsedGroups`, `useShelfGroup`, `useShelfRootRefresh`, `useShelfSort`; `libraryDirectories.domain`, `libraryDiscovery.domain`, `libraryHome.domain`, `libraryOrganization.domain`, `librarySearch.domain`, `prefetch`, `rootRefresh`, `userLibrary` |
| Reader | `reader/`, `components/viewers/` | `App.tsx`; `components/`: `ChapterPager`, `ContentViewer`, `MarkdownViewer`, `mermaid-contrast`, `ScrollToTopButton`, `ShortcutsDialog`, `Sidebar`; `hooks/`: `readAlongCache`, `useBookPrefs`, `useForegroundRepaint`, `useInPlaceHighlight`, `useKeyboardShortcuts`, `useNavbarPosition`, `useProgress`, `useStatusBarScroll`, `useWakeLock`; `contentLoad`, `ensureAsset`, `native-nav`, `readerTree`, `readerTree.domain`, `readAlongRecovery.test`, `scrollCache`, `scrollWithin`, `codeTheme.test` |
| Playback | `playback/`, `audio/` | `components/`: `AudiobookPlayer`, `CoverTile`, `NowPlayingRow`, `PlaybackBar`, `PlaybackChips`, `PlaybackPreparation`, `PlaybackSheet`, `SpatialPlaybackPreview`, `SpeechSettings`; `hooks/`: `useAudioPreloadDriver`, `useBookAudioPreload`; `audioHash`, `audioMedia.domain`, `audioMediaIndex`, `native-audio`, `native-audio.domain`, `native-media`, `nativeAudioRecovery.test` |
| Settings and sync | `settings/`, `sync/`, `replica/`, `locales/` | `components/`: `AudioPreparation`, `OfflineSection`, `PwaOfflineControls`, `SettingsDialog`, `SyncIndicator`; `hooks/`: `useAutoUpdate`, `useFont`, `useOfflineReading`, `useSettings`, `useTheme`, `useWebSocket`; `apiBase`, `apm`, `connectionStore`, `connectivity`, `fonts`, `knownSettings`, `liveSocket`, `native-host`, `native-sync`, `otaReloadUrl`, `otaUpdater`, `pwa`, `pwa-update`, `serverReachability`, `syncBackends`, `syncQueue`, `syncStore`, `webSocketUrl` |
| Planner | `app/`, `i18n/`, `ui/`, `shell/`, `types/`, `testing/`, `styles/`, `platform/`, `font-css/`, `_store/`, `_sync/`, `_sync-idb/` | `app-runtime`, `main.tsx`, `brand`, `px`, `signals`, `bun-test.d`, `vite-env.d`, `moduleBoundaries.test`; everything in `web/` outside `src/` |

Shared files have line-level owners:

- `components/index.ts`, `hooks/index.ts`: change only the lines exporting your own files. Keep the exported name when a component becomes a Connector, so `App.tsx` does not change.
- `scrollMaterials.test.ts`: change only the paths of files you move.
- `authoring-baseline.json`, `unsuffixed-tsx.json`: remove your own entries; after a merge conflict, take either side and run `--update`.

These edges cross owners. The importing side changes last:

- `MarkdownViewer` shows `PlaybackBar`, `SettingsDialog` shows `AudioPreparation`, and `Landing` shows `SyncIndicator` and `ScrollToTopButton`. Turn each into a slot of the outer View. Keep the old file and its exports until the outer owner has moved.
- `Sidebar` and the keyboard hook read the player. Use the `playback.model.ts` atoms, not `audio/player.tsx`.
- A store another feature needs is read through its owner's Model. Ask the planner before adding a Service for another feature's state.

// The composition root over fixtures of every feature. `BackgroundConnector` has
// no story of its own: it renders nothing, and it runs in all of these.

import { type ClosedFixture, composeFixtures, scene } from "@construct/core";
import { SignedOut, SignInOff } from "@/account/account.fixtures.ts";
import { App } from "@/App.tsx";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import {
  EmptyLibrary,
  HugeLibrary,
  OfflineLibrary,
  Shelved,
  UnknownLibrary,
} from "@/library/library.fixtures.ts";
import { Nothing as Silent } from "@/playback/playback.fixtures.ts";
import {
  BookListening,
  BookOffline,
  BookOpen,
  BookReadAloud,
  HugeBook,
  OnShelf,
  PlayingOnShelf,
  PositionSynced,
} from "@/reader/reader.fixtures.ts";
import { FixedPageStyle, Normal } from "@/settings/settings.fixtures.ts";
import {
  Build,
  Downloading,
  Generating,
  HugeQueue,
  Quiet,
  Undisturbed,
} from "@/sync/sync.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { Connected, NoReleaseChannel, Outage, UpdateWaiting } from "./connection.fixtures.ts";

const meta = preview.meta({ title: "App/Whole app", component: App });
export default meta;

/** Everything the app reads, with `parts` replacing what is around them. */
const app = (...parts: readonly ClosedFixture[]) =>
  composeFixtures([
    Silent,
    Shelved,
    Normal,
    FixedPageStyle,
    Quiet,
    Downloading,
    Build,
    Undisturbed,
    Connected,
    SignInOff,
    NoReleaseChannel,
    ...parts,
  ]);

export const Shelf = meta.story({
  ...scene({ fixtureName: "shelf", fixtures: app(OnShelf) }),
});
export const Book = meta.story({
  ...scene({ fixtureName: "book", fixtures: app(BookOpen) }),
});
export const Speaking = meta.story({
  ...scene({ fixtureName: "speaking", fixtures: app(BookReadAloud) }),
});
export const Listening = meta.story({
  ...scene({ fixtureName: "listening", fixtures: app(BookListening) }),
});
/** The shelf's dock carries the row, the strip and the bar. */
export const Busy = meta.story({
  ...scene({
    fixtureName: "busy",
    fixtures: app(PlayingOnShelf, Generating, UpdateWaiting, PositionSynced),
  }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "empty", fixtures: app(OnShelf, EmptyLibrary) }),
});
export const Offline = meta.story({
  ...scene({ fixtureName: "offline-shelf", fixtures: app(OnShelf, OfflineLibrary, Outage) }),
});
/** An expired session: the shelf is the one on this device. */
export const SignedOutShelf = meta.story({
  ...scene({ fixtureName: "signed-out-shelf", fixtures: app(OnShelf, SignedOut) }),
});
/** A first visit: nothing is known but that a sign-in is needed. */
export const SignedOutEmpty = meta.story({
  ...scene({ fixtureName: "signed-out-empty", fixtures: app(OnShelf, UnknownLibrary, SignedOut) }),
});
export const OfflineBook = meta.story({
  ...scene({ fixtureName: "offline-book", fixtures: app(BookOffline, Outage) }),
});
export const Huge = meta.story({
  ...scene({ fixtureName: "huge", fixtures: app(OnShelf, HugeLibrary, HugeQueue) }),
});
export const HugeContents = meta.story({
  ...scene({ fixtureName: "huge-contents", fixtures: app(HugeBook) }),
});
export const LongLabels = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: app(BookOpen, Verbose) }),
});

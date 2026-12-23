import { Context, Data, type Effect } from "effect";
import type { ReadableStore, Store } from "@/_store/store.domain.ts";
import type { Watch } from "@/sync/watching.ts";
import type { MenuBarSettings, Theme, ThemeMode, ThemeVariant } from "@/types/settings.domain";
import type { NarrationQueueStatus } from "./settings.domain.ts";

/** Reader preferences of this device. Deliberately local: a phone and a tablet
 *  want different values, so nothing here is synced to the server. */
export class DevicePreferences extends Context.Service<DevicePreferences, {
  readonly readingLayout: Store<MenuBarSettings>;
  /** Id of the reading font preset. */
  readonly readingFont: Store<string>;
  readonly themeVariant: Store<ThemeVariant>;
  readonly themeMode: Store<ThemeMode>;
  /** Whether the reader's contents sidebar is collapsed on a wide screen. */
  readonly contentsCollapsed: Store<boolean>;
  /** Whether the operating system currently asks for a dark scheme. */
  readonly systemDark: ReadableStore<boolean>;
}>()("liveview/DevicePreferences") {}

/** What the document takes from the preferences outside React: the root's colours
 *  and variables, the system bars and the reading font. */
export class PageStyle extends Context.Service<PageStyle, {
  readonly showTheme: (theme: Theme) => void;
  /** Use a reading font, loading its faces when it is first selected. */
  readonly showFont: (id: string) => void;
  /** Keep the system bars in the shown theme until the returned stop. */
  readonly start: () => () => void;
}>()("liveview/PageStyle") {}

/** The server did not pause or resume the queue. */
export class NarrationQueueFailed extends Data.TaggedError("NarrationQueueFailed")<{
  readonly message: string;
}> {}

/** The server's queue that generates audio for the library. */
export class NarrationQueue extends Context.Service<NarrationQueue, {
  /** The last known summary; null until the server answered once. */
  readonly status: ReadableStore<NarrationQueueStatus | null>;
  readonly watch: Watch;
  readonly setPaused: (paused: boolean) => Effect.Effect<void, NarrationQueueFailed>;
}>()("liveview/NarrationQueue") {}

export type SettingsServices = DevicePreferences | NarrationQueue | PageStyle;

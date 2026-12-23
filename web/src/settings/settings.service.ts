import { Context, Data, type Effect } from "effect";
import type { ReadableStore, Store } from "@/_store/store.domain.ts";
import type { Watch } from "@/sync/watching.ts";
import type { MenuBarSettings, ThemeMode, ThemeVariant } from "@/types/settings.domain";
import type { NarrationQueueStatus } from "./settings.domain.ts";

/** Reader preferences of this device. Deliberately local: a phone and a tablet
 *  want different values, so nothing here is synced to the server. */
export class DevicePreferences extends Context.Service<DevicePreferences, {
  readonly readingLayout: Store<MenuBarSettings>;
  /** Id of the reading font preset. */
  readonly readingFont: Store<string>;
  readonly themeVariant: Store<ThemeVariant>;
  readonly themeMode: Store<ThemeMode>;
  /** Whether the operating system currently asks for a dark scheme. */
  readonly systemDark: ReadableStore<boolean>;
}>()("liveview/DevicePreferences") {}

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

export type SettingsServices = DevicePreferences | NarrationQueue;

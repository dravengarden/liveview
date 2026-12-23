import { Context } from "effect";
import type { ReadableStore, Store } from "@/_store/store.domain.ts";
import type { MenuBarSettings, ThemeMode, ThemeVariant } from "@/types/settings.domain";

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

export type SettingsServices = DevicePreferences;

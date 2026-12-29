// The one Effect runtime. Models build their atoms on it; the app entry seeds
// the Live layers and a story seeds Fixtures, so nothing below picks a layer.
//
// Each feature declares its own service union in `<feature>/<feature>.service.ts`,
// so adding a service to a feature never edits this file.
import { defineAppRuntime } from "@construct/runtime";
import type { AccountServices } from "./account/account.service.ts";
import type { ConnectionServices } from "./app/connection.service.ts";
import type { I18nServices } from "./i18n/i18n.service.ts";
import type { LibraryServices } from "./library/library.service.ts";
import type { PlaybackServices } from "./playback/playback.service.ts";
import type { ReaderServices } from "./reader/reader.service.ts";
import type { SettingsServices } from "./settings/settings.service.ts";
import type { ShellServices } from "./shell/native-release.service.ts";
import type { SyncServices } from "./sync/sync.service.ts";

export type AppServices =
  | AccountServices
  | ConnectionServices
  | I18nServices
  | LibraryServices
  | PlaybackServices
  | ReaderServices
  | SettingsServices
  | ShellServices
  | SyncServices;

export const application = defineAppRuntime<AppServices>();
export const AppRuntime = application.AppRuntime;

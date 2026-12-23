import { Layer } from "effect";
import { devicePreferences } from "./device-preferences.ts";
import { DevicePreferences } from "./settings.service.ts";

export const SettingsLive = Layer.sync(DevicePreferences, devicePreferences);

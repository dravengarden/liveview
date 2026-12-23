import { Effect, Layer } from "effect";
import { watching } from "@/sync/watching.ts";
import { devicePreferences } from "./device-preferences.ts";
import { createNarrationQueue } from "./narration-queue.ts";
import { createPageStyle } from "./page-style.ts";
import {
  DevicePreferences,
  NarrationQueue,
  NarrationQueueFailed,
  PageStyle,
} from "./settings.service.ts";

export const SettingsLive = Layer.mergeAll(
  Layer.sync(DevicePreferences, devicePreferences),
  Layer.sync(PageStyle, createPageStyle),
  Layer.sync(NarrationQueue, () => {
    const { status, watch, setPaused } = createNarrationQueue();
    return {
      status,
      watch: watching(watch),
      setPaused: (paused) =>
        Effect.tryPromise({
          try: () => setPaused(paused),
          catch: (cause) => new NarrationQueueFailed({ message: String(cause) }),
        }),
    };
  }),
);

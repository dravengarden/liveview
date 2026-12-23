import { Effect, Layer } from "effect";
import { watching } from "@/sync/watching.ts";
import { createNativeReleasePrompt, getNativeAppVersion, openNativeReleaseUrl } from "./native-release.ts";
import { NativeRelease, type ShellServices, StoreUnavailable } from "./native-release.service.ts";

export const ShellLive: Layer.Layer<ShellServices> = Layer.sync(NativeRelease, () => {
  const prompt = createNativeReleasePrompt();
  return {
    offer: prompt.offer,
    watch: (source) =>
      watching(() => prompt.watch({ ...source, getCurrentVersion: getNativeAppVersion })),
    dismiss: (appId) => Effect.sync(() => prompt.dismiss(appId)),
    openStore: (url) =>
      Effect.tryPromise({
        try: () => openNativeReleaseUrl(url),
        catch: (cause) => new StoreUnavailable({ cause }),
      }),
  };
});

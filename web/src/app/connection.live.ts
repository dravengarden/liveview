import { Effect, Layer } from "effect";
import { connectionStore } from "@/connectionStore.ts";
import { Connection, ReleaseChannel, UpdateFailed } from "./connection.service.ts";
import { nativeReleaseSource } from "./native-release-source.ts";

export const ConnectionLive = Layer.mergeAll(
  Layer.succeed(Connection, {
    banner: connectionStore.banner,
    applyUpdate: Effect.tryPromise({
      try: () => connectionStore.applyUpdate(),
      catch: (cause) => new UpdateFailed({ cause }),
    }),
  }),
  Layer.succeed(ReleaseChannel, {
    source: nativeReleaseSource(
      import.meta.env["VITE_NATIVE_RELEASE_APP_ID"] as string | undefined,
      import.meta.env["VITE_NATIVE_RELEASE_MANIFEST_URL"] as string | undefined,
    ),
  }),
);

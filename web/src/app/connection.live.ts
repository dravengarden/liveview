import { Effect, Layer } from "effect";
import { connectionStore } from "@/connectionStore.ts";
import { Connection, UpdateFailed } from "./connection.service.ts";

export const ConnectionLive = Layer.succeed(Connection, {
  banner: connectionStore.banner,
  applyUpdate: Effect.tryPromise({
    try: () => connectionStore.applyUpdate(),
    catch: (cause) => new UpdateFailed({ cause }),
  }),
});

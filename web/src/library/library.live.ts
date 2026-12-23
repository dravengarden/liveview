import { Effect, Layer } from "effect";
import { userLibraryClient } from "@/userLibrary.ts";
import {
  OrganizationRejected,
  Shelf,
  ShelfPreferences,
  UserOrganization,
} from "./library.service.ts";
import { shelfPort } from "./shelf-port.ts";
import { shelfPreferences } from "./shelf-preferences.ts";

const attempt = (request: () => Promise<void>): Effect.Effect<void, OrganizationRejected> =>
  Effect.tryPromise({
    try: request,
    catch: (cause) =>
      new OrganizationRejected({ message: cause instanceof Error ? cause.message : String(cause) }),
  });

/** Every Live layer of the library feature, merged. */
export const LibraryLive = Layer.mergeAll(
  Layer.succeed(Shelf, shelfPort),
  Layer.sync(ShelfPreferences, shelfPreferences),
  Layer.sync(UserOrganization, () => {
    const client = userLibraryClient();
    return {
      library: client.library,
      canUndo: client.canUndo,
      change: (operations) => attempt(() => client.change(operations)),
      undo: attempt(client.undo),
    };
  }),
);

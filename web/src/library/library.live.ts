import { Effect, Layer } from "effect";
import { I18n } from "@/i18n/i18n.service.ts";
import { ReaderCatalog } from "@/reader/reader.service.ts";
import { Narration, Reachability } from "@/sync/sync.service.ts";
import { userLibraryClient } from "@/userLibrary.ts";
import {
  OrganizationRejected,
  Shelf,
  ShelfPreferences,
  UserOrganization,
} from "./library.service.ts";
import { shelfData } from "./shelf-data.ts";
import { shelfPreferences } from "./shelf-preferences.ts";

const attempt = (request: () => Promise<void>): Effect.Effect<void, OrganizationRejected> =>
  Effect.tryPromise({
    try: request,
    catch: (cause) =>
      new OrganizationRejected({ message: cause instanceof Error ? cause.message : String(cause) }),
  });

/** The shelf keeps no state of its own: it is derived from the features that own
 *  it, whose services `main.tsx` provides. */
const ShelfLive = Layer.effect(
  Shelf,
  Effect.gen(function* () {
    const { books, recent, textForest, audioForest } = yield* ReaderCatalog;
    const { language } = yield* I18n;
    const { status: narration } = yield* Narration;
    const { downloadedText } = yield* Reachability;
    return shelfData({
      books, recent, textForest, audioForest, language, narration, downloadedText,
    });
  }),
);

/** Every Live layer of the library feature, merged. */
export const LibraryLive = Layer.mergeAll(
  ShelfLive,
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

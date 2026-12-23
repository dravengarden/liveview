import { valueFixture } from "@construct/core";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { NativeReleaseOffer } from "./native-release.domain.ts";
import { NativeRelease, StoreUnavailable } from "./native-release.service.ts";

const newer: NativeReleaseOffer = {
  currentVersion: "1.0.0",
  latestVersion: "2.0.0",
  mandatory: false,
  releaseNotes: "Faster opening of large books.",
  channel: { kind: "app_store", url: "https://store.example/reader" },
};
const offering = (
  offer: NativeReleaseOffer | null,
  openStore: Effect.Effect<void, StoreUnavailable> = Effect.void,
) =>
  valueFixture(NativeRelease, {
    offer: memoryStore(offer),
    watch: () => Effect.void,
    dismiss: () => Effect.void,
    openStore: () => openStore,
  });

export const NewerRelease = offering(newer);
export const MandatoryRelease = offering({ ...newer, mandatory: true });
export const HugeNotes = offering({
  ...newer,
  releaseNotes: Array(200).fill("One more line of release notes.").join("\n"),
});
/** Nothing newer, and also what a failed check looks like. */
export const NoRelease = offering(null);
export const failures = {
  "store-unavailable": offering(newer, Effect.fail(new StoreUnavailable({ cause: "offline" }))),
};

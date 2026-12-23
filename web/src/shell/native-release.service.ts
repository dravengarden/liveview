import { Context, Data, type Effect } from "effect";
import type { ReadableStore } from "@/_store/store.domain.ts";
import type { Watch } from "@/sync/watching.ts";
import type { NativeReleaseOffer, NativeReleaseSource } from "./native-release.domain.ts";

/** The store page could not be opened from this shell. */
export class StoreUnavailable extends Data.TaggedError("StoreUnavailable")<{
  readonly cause: unknown;
}> {}

/** A newer version of the native shell than the installed one. */
export class NativeRelease extends Context.Service<NativeRelease, {
  readonly offer: ReadableStore<NativeReleaseOffer | null>;
  /** Check now and whenever the app returns to the foreground. A failed check
   *  changes nothing: it must never block the working offline shell. */
  readonly watch: (source: NativeReleaseSource) => Watch;
  /** Do not offer this release again. A mandatory one stays. */
  readonly dismiss: (appId: string) => Effect.Effect<void>;
  readonly openStore: (url: string) => Effect.Effect<void, StoreUnavailable>;
}>()("liveview/NativeRelease") {}

export type ShellServices = NativeRelease;

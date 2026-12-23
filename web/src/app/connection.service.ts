import { Context, Data, type Effect } from "effect";
import type { ReadableStore } from "@/_store/store.domain.ts";
import type { Banner } from "./connection.domain.ts";

/** The new reader build could not be installed; the current one keeps running. */
export class UpdateFailed extends Data.TaggedError("UpdateFailed")<{
  readonly cause: unknown;
}> {}

/** Reachability of the server and freshness of the running reader build. */
export class Connection extends Context.Service<Connection, {
  readonly banner: ReadableStore<Banner | undefined>;
  /** Install the waiting build and reload into it. */
  readonly applyUpdate: Effect.Effect<void, UpdateFailed>;
}>()("liveview/Connection") {}

/** Where to look for a newer native app. */
export interface NativeReleaseSource {
  readonly appId: string;
  readonly manifestUrl: string;
}

/** Releases of the native shell around this page. They cannot be installed from
 *  here: the reader is sent to the store. */
export class NativeRelease extends Context.Service<NativeRelease, {
  /** Null when this build was given no release channel. */
  readonly source: ReadableStore<NativeReleaseSource | null>;
}>()("liveview/NativeRelease") {}

export type ConnectionServices = Connection | NativeRelease;

import { Context, Data, type Effect } from "effect";
import type { ReadableStore } from "@/_store/store.domain.ts";
import type { NativeReleaseSource } from "@/shell/native-release.domain.ts";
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

/** Where this build looks for a newer native app. The shell's NativeRelease
 *  service does the looking. */
export class ReleaseChannel extends Context.Service<ReleaseChannel, {
  /** Null when this build was given no release channel. */
  readonly source: ReadableStore<NativeReleaseSource | null>;
}>()("liveview/ReleaseChannel") {}

export type ConnectionServices = Connection | ReleaseChannel;

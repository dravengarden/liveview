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

export type ConnectionServices = Connection;

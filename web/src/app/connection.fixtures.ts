import { valueFixture } from "@construct/core";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { BannerKind } from "./connection.domain.ts";
import { Connection, ReleaseChannel, UpdateFailed } from "./connection.service.ts";

const showing = (
  kind: BannerKind | undefined,
  applyUpdate: Effect.Effect<void, UpdateFailed> = Effect.void,
) => valueFixture(Connection, { banner: memoryStore(kind && { kind }), applyUpdate });

/** The usual reason the banner appears: the server stopped answering. */
export const Outage = showing("down");
/** Nothing to report. */
export const Connected = showing(undefined);
export const Recovered = showing("reconnected");
export const UpdateWaiting = showing("update");

export const alternatives = {
  connected: { layer: Connected },
  recovered: { layer: Recovered },
  "update-waiting": { layer: UpdateWaiting },
};
export const failures = {
  "update-failed": showing("update", Effect.fail(new UpdateFailed({ cause: "offline" }))),
};

/** This build was given no release channel. */
export const NoReleaseChannel = valueFixture(ReleaseChannel, { source: memoryStore(null) });

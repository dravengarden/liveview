import { tracked } from "@construct/runtime";
import { Effect } from "effect";
import { AppRuntime } from "@/app-runtime.ts";
import { Connection, ReleaseChannel } from "./connection.service.ts";
import { storeAtom } from "./store-atom.ts";

export const connectionBanner = storeAtom(
  "connection banner",
  Effect.map(Connection, (s) => s.banner),
);

/** Runs the update the reader tapped; its result is the state of that attempt. */
export const applyUpdate = AppRuntime.fn((_: void) =>
  tracked("apply reader update", Effect.flatMap(Connection, (s) => s.applyUpdate))
);

export const nativeReleaseSource = storeAtom(
  "native release source",
  Effect.map(ReleaseChannel, (s) => s.source),
);

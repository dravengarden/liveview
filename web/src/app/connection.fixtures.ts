import { valueFixture } from "@construct/core";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { BannerKind } from "./connection.domain.ts";
import { Connection, NativeRelease, UpdateFailed } from "./connection.service.ts";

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

// ── Releases of the native app ──────────────────────────────────────────────

/** A release channel whose manifest is `manifest`, without a server. */
const releasing = (manifest: object) =>
  valueFixture(NativeRelease, {
    source: memoryStore({
      appId: "app.example.reader",
      manifestUrl: `data:application/json,${encodeURIComponent(JSON.stringify(manifest))}`,
    }),
  });
const release = {
  schema_version: 1,
  app_id: "app.example.reader",
  latest_version: "2.0.0",
  release_notes: "Playback keeps going when the screen locks.",
  channels: [{ kind: "testflight", url: "itms-beta://example.com/join" }],
};
/** This build was given no release channel. */
export const NoReleaseChannel = valueFixture(NativeRelease, { source: memoryStore(null) });
export const ReleaseWaiting = releasing(release);
export const ReleaseRequired = releasing({ ...release, minimum_version: "1.5.0" });
export const ReleaseWithLongNotes = releasing({
  ...release,
  release_notes: Array.from({ length: 40 }, (_, i) =>
    `${i + 1}. ${"A change that takes a while to explain. ".repeat(3)}`).join("\n"),
});
/** The channel answers with something that is not a release. */
export const ReleaseUnreadable = releasing({ schema_version: 99 });

import { scene } from "@construct/core";
import preview from "#storybook/preview.tsx";
import {
  NoReleaseChannel,
  ReleaseRequired,
  ReleaseUnreadable,
  ReleaseWaiting,
  ReleaseWithLongNotes,
} from "./connection.fixtures.ts";
import { NativeReleaseConnector } from "./native-release.connector.tsx";

const meta = preview.meta({
  title: "App/Native release",
  component: NativeReleaseConnector,
  // The prompt asks the native bridge for the installed version, and stays away
  // without one.
  loaders: [() => {
    Reflect.set(globalThis, "__TAURI__", { app: { getVersion: () => Promise.resolve("1.0.0") } });
    return {};
  }],
  beforeEach: () => () => void Reflect.deleteProperty(globalThis, "__TAURI__"),
});
export default meta;

export const Waiting = meta.story({
  ...scene({ fixtureName: "release-waiting", fixtures: ReleaseWaiting }),
});
export const Required = meta.story({
  ...scene({ fixtureName: "release-required", fixtures: ReleaseRequired }),
});
export const LongNotes = meta.story({
  ...scene({ fixtureName: "long-notes", fixtures: ReleaseWithLongNotes }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "no-channel", fixtures: NoReleaseChannel }),
});
export const Unreadable = meta.story({
  ...scene({ fixtureName: "unreadable", fixtures: ReleaseUnreadable }),
});

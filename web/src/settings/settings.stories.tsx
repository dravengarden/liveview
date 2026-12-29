import { mergeFixtures, scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { within } from "@construct/react/testing";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import {
  Build,
  Downloading,
  DownloadsFailing,
  EverythingStored,
  HugeLibrary,
  InBrowser,
  LimitedBrowser,
  NothingStored,
  OfflineLibrary,
  StorageFull,
} from "@/sync/sync.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import {
  AudioPreparationConnector,
  OfflinePanelConnector,
  SettingsConnector,
} from "./settings.connector.tsx";
import {
  Empty as NoQueue,
  Failing,
  Huge,
  Normal,
  QueueUnreachable,
} from "./settings.fixtures.ts";

const meta = preview.meta({ title: "Settings", component: SettingsConnector });
export default meta;

const open = step<StoryContext>("open the settings", async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole("button"));
});
const tap = (name: RegExp) =>
  step<StoryContext>(`tap ${name.source}`, async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name }));
  });

const screen = mergeFixtures(mergeFixtures(Normal, Downloading), Build);

export const Screen = meta.story({
  ...scene({ fixtureName: "settings", fixtures: screen }),
  play: scriptPlay<StoryContext>(open),
});
export const Empty = meta.story({
  ...scene({
    fixtureName: "nothing-yet",
    fixtures: mergeFixtures(mergeFixtures(NoQueue, NothingStored), Build),
  }),
  play: scriptPlay<StoryContext>(open),
});
export const LegacyValues = meta.story({
  ...scene({
    fixtureName: "legacy-values",
    fixtures: mergeFixtures(mergeFixtures(Huge, HugeLibrary), Build),
  }),
  play: scriptPlay<StoryContext>(open),
});
export const LongText = meta.story({
  ...scene({ fixtureName: "verbose-settings", fixtures: mergeFixtures(screen, Verbose) }),
  play: scriptPlay<StoryContext>(open),
});

export const Downloads = meta.story({
  render: () => <OfflinePanelConnector />,
  ...scene({
    fixtureName: "downloading",
    fixtures: Downloading,
    alternatives: {
      "nothing-stored": { layer: NothingStored },
      "everything-stored": { layer: EverythingStored },
      "huge-library": { layer: HugeLibrary },
      "in-browser": { layer: InBrowser },
    },
    failures: {
      offline: OfflineLibrary,
      "storage-full": StorageFull,
      "downloads-failing": DownloadsFailing,
    },
  }),
});
export const DownloadsOffline = meta.story({
  render: () => <OfflinePanelConnector />,
  ...scene({ fixtureName: "offline", fixtures: OfflineLibrary }),
});
export const DownloadsFull = meta.story({
  render: () => <OfflinePanelConnector />,
  ...scene({ fixtureName: "storage-full", fixtures: StorageFull }),
});
/** Deleting the kept audio takes its note away; the full device stays full. */
export const KeptAudioRemoved = meta.story({
  render: () => <OfflinePanelConnector />,
  ...scene({ fixtureName: "storage-full", fixtures: StorageFull }),
  play: scriptPlay<StoryContext>(
    tap(/^Delete/),
    step("confirm", async ({ canvasElement, userEvent }) => {
      const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
      await userEvent.click(within(dialog).getByRole("button", { name: /^Delete/ }));
    }),
  ),
});
/** The browser refuses to protect the downloads from eviction. */
export const StorageDeclined = meta.story({
  render: () => <OfflinePanelConnector />,
  ...scene({ fixtureName: "storage-declined", fixtures: LimitedBrowser }),
  play: scriptPlay<StoryContext>(tap(/persistent storage/)),
});

export const AudioQueue = meta.story({
  render: () => <AudioPreparationConnector />,
  ...scene({
    fixtureName: "queue-running",
    fixtures: Normal,
    alternatives: { "no-queue": { layer: NoQueue }, "huge-queue": { layer: Huge } },
    failures: { unreachable: Failing },
  }),
  play: scriptPlay<StoryContext>(tap(/Audio ready/)),
});
/** Resuming fails, and the reason stays beside the button. */
export const AudioQueueUnreachable = meta.story({
  render: () => <AudioPreparationConnector />,
  ...scene({ fixtureName: "queue-unreachable", fixtures: QueueUnreachable }),
  play: scriptPlay<StoryContext>(tap(/Audio ready/), tap(/^Resume/)),
});

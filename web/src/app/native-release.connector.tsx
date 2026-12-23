import { useConstructResult } from "@construct/runtime/react";
import { useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { nativeReleaseChannelLabel, type NativeReleaseSource } from "@/shell/native-release.domain.ts";
import {
  dismissNativeRelease,
  nativeReleaseOffered,
  openNativeStore,
  watchNativeRelease,
} from "@/shell/native-release.model.ts";
import { nativeReleaseSource } from "./connection.model.ts";
import { NativeReleaseUpdateView } from "@/shell/native-release-update.view.tsx";

const LABELS = {
  title: "A new version is available",
  mandatory: "This update is required to keep using the native app safely.",
  storeHint: "The store will open so you can review and install the update manually.",
  openFailed: "Could not open the update destination. Please open the store manually.",
  later: "Later",
} as const;

/** The prompt for a newer native release. */
export function NativeReleaseUpdatePrompt(
  { appId, manifestUrl }: NativeReleaseSource,
): ReactNode {
  useAtomMount(watchNativeRelease({ appId, manifestUrl }));
  const offer = useAtomValue(nativeReleaseOffered);
  const attempt = useConstructResult(openNativeStore);
  const openStore = useAtomSet(openNativeStore);
  const dismiss = useAtomSet(dismissNativeRelease);
  const channel = offer?.channel;
  if (!offer || !channel) return null;
  return (
    <NativeReleaseUpdateView
      currentVersion={offer.currentVersion}
      latestVersion={offer.latestVersion}
      mandatory={offer.mandatory}
      releaseNotes={offer.releaseNotes}
      openError={AsyncResult.isFailure(attempt) && !attempt.waiting}
      labels={{ ...LABELS, open: nativeReleaseChannelLabel(channel) }}
      onDismiss={() => dismiss(appId)}
      onOpen={() => openStore(channel.url)}
    />
  );
}

/** Points to the store when a newer native app was released. */
export function NativeReleaseConnector(): ReactNode {
  const source = useAtomValue(nativeReleaseSource);
  return source && <NativeReleaseUpdatePrompt {...source} />;
}

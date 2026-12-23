// The prompt for a newer native release: the check in native-release.ts joined
// to its dialog.
//
// No layer suffix yet: it belongs in a Connector over a Service, which has to be
// registered in app-runtime.ts and main.tsx.

import { useEffect, useState } from "react";
import { useStore } from "@/_store/use-store.ts";
import {
  createNativeReleasePrompt,
  getNativeAppVersion,
  openNativeReleaseUrl,
} from "./native-release.ts";
import { nativeReleaseChannelLabel } from "./native-release.domain.ts";
import { NativeReleaseUpdateView } from "./native-release-update.view.tsx";

export interface NativeReleaseUpdatePromptProps {
  readonly appId: string;
  readonly manifestUrl: string;
  readonly getCurrentVersion?: () => Promise<string | null>;
  readonly openUrl?: (url: string) => Promise<void>;
}

const LABELS = {
  title: "A new version is available",
  mandatory: "This update is required to keep using the native app safely.",
  storeHint: "The store will open so you can review and install the update manually.",
  openFailed: "Could not open the update destination. Please open the store manually.",
  later: "Later",
} as const;

export function NativeReleaseUpdatePrompt({
  appId,
  manifestUrl,
  getCurrentVersion = getNativeAppVersion,
  openUrl = openNativeReleaseUrl,
}: NativeReleaseUpdatePromptProps): React.JSX.Element | null {
  const [prompt] = useState(createNativeReleasePrompt);
  const offer = useStore(prompt.offer);
  const [openError, setOpenError] = useState(false);

  useEffect(
    () => prompt.watch({ appId, manifestUrl, getCurrentVersion }),
    [prompt, appId, getCurrentVersion, manifestUrl],
  );

  const channel = offer?.channel;
  if (!offer || !channel) return null;

  return (
    <NativeReleaseUpdateView
      currentVersion={offer.currentVersion}
      latestVersion={offer.latestVersion}
      mandatory={offer.mandatory}
      releaseNotes={offer.releaseNotes}
      openError={openError}
      labels={{ ...LABELS, open: nativeReleaseChannelLabel(channel) }}
      onDismiss={() => prompt.dismiss(appId)}
      onOpen={() => {
        setOpenError(false);
        void openUrl(channel.url).catch(() => setOpenError(true));
      }}
    />
  );
}

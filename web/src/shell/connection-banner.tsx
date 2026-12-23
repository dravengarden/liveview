// ConnectionBanner — the floating connection / version bar rendered from a
// `ConnectionStore` (see connection-store.ts for the policy).

import { type ReactNode, useEffect, useState } from "react";
import type { BannerKind, ConnectionStore } from "./connection-store.ts";
import { type ShellLabels, useShellLabels } from "./shell-labels.tsx";
import { StatusBannerView, UpdatePillView } from "./status-banner.view.tsx";

// Seconds the update bar counts down before reloading on its own.
const DEFAULT_UPDATE_COUNTDOWN_SECS = 3;

// Host-translated labels (English by default). The update line shows its live
// 3→0 countdown.
function bannerLabel(kind: BannerKind, secs: number, labels: ShellLabels): string {
  if (kind === "down") {
    return labels.connectionLost;
  }
  if (kind === "reconnected") {
    return labels.reconnected;
  }
  return labels.updateReloading(Math.max(0, secs));
}

export interface ConnectionBannerProps {
  readonly store: ConnectionStore;
  /** Seconds the update bar counts down before reloading. Default 3. */
  readonly countdownSecs?: number;
  /** A reader can defer updates until an explicit tap. */
  readonly updateLabel?: string;
  readonly updateFailedLabel?: string;
  /** With `updateLabel`, present the deferred update as a bottom pill offset
   *  by this CSS length (the app's bottom chrome) instead of the top bar, so
   *  the prompt stays reachable and never covers the top of the content. */
  readonly updateBottomOffset?: string;
}

/** Binds the connection store to the banner: the update countdown, the explicit
 *  update tap and its failure. */
export function ConnectionBanner(props: ConnectionBannerProps): ReactNode {
  const { store, countdownSecs = DEFAULT_UPDATE_COUNTDOWN_SECS } = props;
  const banner = store.useConnectionBanner();
  const labels = useShellLabels();
  const isUpdate = banner?.kind === "update";
  const [secs, setSecs] = useState(countdownSecs);
  const [updating, setUpdating] = useState(false);
  const [updateFailed, setUpdateFailed] = useState(false);

  // Drive the update countdown (and only it). Resets whenever we're not on the
  // update state so a later redeploy starts a fresh 3→0.
  useEffect(() => {
    if (!isUpdate || props.updateLabel) {
      setSecs(countdownSecs);
      return;
    }
    // 3 means three real seconds: show 3, 2, 1, then apply as the counter reaches
    // zero. Waiting for -1 made the nominal three-second countdown last four.
    if (secs <= 0) {
      void store.applyUpdate();
      return;
    }
    const t = setTimeout(() => setSecs((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [isUpdate, secs, countdownSecs, store, props.updateLabel]);

  if (!banner) {
    return null;
  }

  const applyUpdate = (): void => {
    setUpdating(true);
    setUpdateFailed(false);
    void store.applyUpdate().catch(() => {
      setUpdateFailed(true);
      setUpdating(false);
    });
  };
  const failedLabel = props.updateFailedLabel ?? "Update failed. Try again.";

  if (isUpdate && props.updateLabel && props.updateBottomOffset !== undefined) {
    return (
      <UpdatePillView
        label={updateFailed ? failedLabel : props.updateLabel}
        busy={updating}
        bottomOffset={props.updateBottomOffset}
        onPress={applyUpdate}
      />
    );
  }

  return (
    <StatusBannerView
      kind={banner.kind}
      label={bannerLabel(banner.kind, secs, labels)}
      offlineCapable={store.offlineCapable}
      action={isUpdate && props.updateLabel
        ? { label: props.updateLabel, busy: updating, onPress: applyUpdate }
        : undefined}
      error={updateFailed ? failedLabel : undefined}
    />
  );
}

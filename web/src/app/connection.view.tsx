import type { ReactNode } from "react";
import { StatusBannerView, UpdatePillView } from "@/shell/status-banner.view.tsx";
import type { BannerKind } from "./connection.domain.ts";

export interface ConnectionViewProps {
  /** Nothing is rendered while there is nothing to report. */
  readonly kind: BannerKind | undefined;
  readonly label: string;
  /** The update was tapped and is being installed. */
  readonly updating: boolean;
  readonly onUpdate: () => void;
}

/** An outage or recovery as a bar on the top edge; a waiting update as a pill
 *  above the visible surface's bottom dock, clear of the top of the content. */
export function ConnectionView(
  { kind, label, updating, onUpdate }: ConnectionViewProps,
): ReactNode {
  if (kind === undefined) return null;
  if (kind === "update") {
    return (
      <UpdatePillView
        label={label}
        busy={updating}
        bottomOffset="var(--lv-dock-max-h, 0px)"
        onPress={onUpdate}
      />
    );
  }
  return <StatusBannerView kind={kind} label={label} offlineCapable />;
}

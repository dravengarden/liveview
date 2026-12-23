// SettingsSheet — the unified settings affordance.
//
// A gear button that opens the SAME settings surface everywhere, only the
// container adapts to the viewport:
//   • mobile (< sm): a bottom sheet that slides up from the bottom edge.
//   • desktop (≥ sm): a centered dialog.
//
// Apps fill it with their own settings rows via `children` (e.g. the shared
// ThemeModeControl). Keeping the gear + surface here means every app's settings
// look and behave identically.

import { createContext, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";

import { BottomSheet } from "./bottom-sheet.tsx";
import { SettingsBodyView, SettingsGearView, ThemeModeControlView } from "./settings-sheet.view.tsx";
import type { ThemeChoice } from "./theme-types.domain.ts";

const SettingsSurfaceOpen = createContext(true);
/** Retained settings panels suspend their UI-only work while hidden. */
export function useSettingsSurfaceOpen(): boolean {
  return useContext(SettingsSurfaceOpen);
}

export interface SettingsSheetProps {
  /** Heading at the top of the sheet/dialog. Default "Settings". */
  readonly title?: string;
  /** Settings rows — e.g. a {@link ThemeModeControl}. */
  readonly children: ReactNode;
  /** Widen the desktop/tablet dialog for content-rich settings (see
   *  {@link BottomSheet}'s `wide`). No effect on the mobile sheet. */
  readonly wide?: boolean;
  /** Give the MOBILE sheet a full-screen **frosted-glass cover**: a near-opaque
   *  material over an opaque backdrop, so the page never bleeds through. No
   *  effect on desktop — that is always a centered dialog. Opt-in. */
  readonly cover?: boolean;
  /** Mount the surface outside transformed/clipped navigation chrome. The gear
   *  stays inline; the caller owns a stable, untransformed overlay container. */
  readonly surfaceContainer?: HTMLElement | null;
}

/**
 * The gear + responsive settings surface. Drop it into a top-bar `actions` slot
 * (or any chrome); it owns its own open/close state.
 */
export function SettingsSheet(
  { title = "Settings", children, wide = false, cover = false, surfaceContainer }: SettingsSheetProps,
): ReactNode {
  const [open, setOpen] = useState(false);
  const close = (): void => {
    setOpen(false);
  };
  const surface = (
    <BottomSheet open={open} onClose={close} title={title} wide={wide} cover={cover} keepMounted>
      <SettingsSurfaceOpen.Provider value={open}>
        <SettingsBodyView>{children}</SettingsBodyView>
      </SettingsSurfaceOpen.Provider>
    </BottomSheet>
  );

  return (
    <>
      <SettingsGearView title={title} onOpen={() => setOpen(true)} />
      {
        /* One responsive surface for every viewport (BottomSheet): a momentum
          sheet on mobile — full-screen frosted-glass cover when `cover` — and a
          centered dialog on desktop, with safe-area padding + status-bar dimming
          handled inside. `cover` only flavours the MOBILE sheet. */
      }
      {surfaceContainer ? createPortal(surface, surfaceContainer) : surface}
    </>
  );
}

const THEME_LABELS: Readonly<Record<ThemeChoice, string>> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/**
 * Shared theme picker: a System / Light / Dark segmented control. Goes inside a
 * {@link SettingsSheet}. Identical in every app so theme selection feels the
 * same product-wide.
 */
export function ThemeModeControl(props: {
  readonly value: ThemeChoice;
  readonly onChange: (value: ThemeChoice) => void;
}): ReactNode {
  return <ThemeModeControlView heading="Theme" labels={THEME_LABELS} {...props} />;
}

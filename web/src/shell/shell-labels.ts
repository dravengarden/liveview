// ShellLabels — the user-visible strings the shell primitives render on their
// own (close buttons, navigation landmarks, lightbox controls). The primitives
// stay business-free: they read these through a context whose default is plain
// English, and the host app supplies translated labels once, near its i18n root
// (ShellLabelsProvider in shell-labels.frame.tsx).

import { createContext } from "react";

export interface ShellLabels {
  readonly close: string;
  readonly back: string;
  readonly navigation: string;
  readonly openNavigation: string;
  readonly closeNavigation: string;
  readonly collapseNavigation: string;
  readonly imagePreview: string;
  readonly previousImage: string;
  readonly nextImage: string;
  readonly zoomIn: string;
  readonly zoomOut: string;
}

export const DEFAULT_SHELL_LABELS: ShellLabels = {
  close: "Close",
  back: "Back",
  navigation: "Navigation",
  openNavigation: "Open navigation",
  closeNavigation: "Close navigation",
  collapseNavigation: "Collapse navigation",
  imagePreview: "Image preview",
  previousImage: "Previous image",
  nextImage: "Next image",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
};

export const ShellLabelsContext = createContext<ShellLabels>(DEFAULT_SHELL_LABELS);

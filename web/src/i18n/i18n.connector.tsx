import { useAtomValue } from "@effect/atom-react";
import { type ReactNode, useMemo } from "react";
import type { ShellLabels } from "@/shell/shell-labels.ts";
import { ShellLabelsProvider } from "@/shell/shell-labels.frame.tsx";
import { i18n } from "./i18n.model.ts";

/** Hands the active language to the shell primitives (sheets, navigation,
 *  lightbox), which know nothing of the app and default to English. */
export function ShellLabelsConnector({ children }: { readonly children: ReactNode }): ReactNode {
  const { t } = useAtomValue(i18n);
  const labels = useMemo<ShellLabels>(() => ({
    close: t("shell.close"),
    back: t("shell.back"),
    navigation: t("shell.navigation"),
    openNavigation: t("shell.openNavigation"),
    closeNavigation: t("shell.closeNavigation"),
    collapseNavigation: t("shell.collapseNavigation"),
    imagePreview: t("shell.imagePreview"),
    previousImage: t("shell.previousImage"),
    nextImage: t("shell.nextImage"),
    zoomIn: t("shell.zoomIn"),
    zoomOut: t("shell.zoomOut"),
  }), [t]);
  return <ShellLabelsProvider labels={labels}>{children}</ShellLabelsProvider>;
}

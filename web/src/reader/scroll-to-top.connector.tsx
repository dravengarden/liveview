import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { type ReactNode, type RefObject, useState } from "react";
import { i18n } from "@/i18n/i18n.model.ts";
import { ScrollToTopButtonView } from "@/ui/ScrollToTopButton.view.tsx";
import { scrollToTop } from "./scroll-to-top.model.ts";
import { returnToTop } from "./status-bar-scroll.ts";

/**
 * A floating "scroll to top" button for a scroll container. Watches `targetRef`
 * and fades in past the threshold; tapping it smooth-scrolls that container to
 * the top. Positioned `absolute`, so it must live inside a `position: relative`
 * content area.
 *
 * `bottomLift` is added to the button's bottom offset so it rides above the
 * surface's bottom dock, which overlays the same content area: pass
 * `var(--lv-dock-h, 0px)`; 0 keeps the plain placement.
 */
export function ScrollToTopConnector(
  { targetRef, bottomLift = "0px" }: {
    readonly targetRef: RefObject<HTMLElement | null>;
    readonly bottomLift?: string;
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const [{ shown, watch }] = useState(() => scrollToTop(targetRef));
  useAtomMount(watch);
  return (
    <ScrollToTopButtonView
      shown={useAtomValue(shown)}
      label={t("app.scrollTop")}
      bottomLift={bottomLift}
      onPress={() => targetRef.current && returnToTop(targetRef.current)}
    />
  );
}

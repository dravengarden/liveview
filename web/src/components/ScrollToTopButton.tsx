import { type RefObject, useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { ScrollToTopButtonView } from "@/ui/ScrollToTopButton.view.tsx";

// Reveal the button once the reader has scrolled past ~1.5 screens — far enough
// that "back to top" is a real shortcut, not noise on a short page. The native
// iOS "tap the status bar" gesture never reaches a PWA's inner scroll container,
// so this explicit affordance is the reliable way back up.
const SHOW_AFTER_PX = 700;

/** True once `targetRef` has scrolled past the reveal threshold. */
function useScrolledPast(targetRef: RefObject<HTMLElement | null>): boolean {
  const [shown, setShown] = useState(false);
  const shownRef = useRef(false);

  useEffect(() => {
    const el = targetRef.current;
    if (!el) return undefined;
    const onScroll = (): void => {
      const next = el.scrollTop > SHOW_AFTER_PX;
      // Scroll can fire every display frame. Do not enqueue a React update when
      // the threshold state did not change; the FAB only needs two updates for
      // an entire gesture (entering/leaving the top region).
      if (next === shownRef.current) return;
      shownRef.current = next;
      setShown(next);
    };
    onScroll(); // sync to the current position on mount
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [targetRef]);

  return shown;
}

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
export function ScrollToTopButton(
  { targetRef, bottomLift = "0px" }: {
    targetRef: RefObject<HTMLElement | null>;
    bottomLift?: string;
  },
): React.JSX.Element {
  const { t } = useI18n();
  const shown = useScrolledPast(targetRef);
  const toTop = (): void => {
    targetRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };
  return (
    <ScrollToTopButtonView
      shown={shown}
      label={t("app.scrollTop")}
      bottomLift={bottomLift}
      onPress={toTop}
    />
  );
}

import { useAtom } from "@effect/atom-react";
import { useCallback } from "react";
import { readingLayout } from "@/settings/settings.model.ts";
import type { MenuBarSettings } from "@/types/settings.domain";

interface UseSettingsResult {
  menuBarSettings: MenuBarSettings;
  setContentMaxWidth: (width: number) => void;
  setLineHeight: (lh: number) => void;
  setFontScale: (scale: number) => void;
}

/** Reading-layout preferences (margin, line height, app font scale). */
export function useSettings(): UseSettingsResult {
  const [menuBarSettings, setLayout] = useAtom(readingLayout);

  const setContentMaxWidth = useCallback((width: number) => {
    setLayout((prev) => ({ ...prev, contentMaxWidth: width }));
  }, [setLayout]);

  const setLineHeight = useCallback((lh: number) => {
    setLayout((prev) => ({ ...prev, lineHeight: lh }));
  }, [setLayout]);

  const setFontScale = useCallback((scale: number) => {
    setLayout((prev) => ({ ...prev, fontScale: scale }));
  }, [setLayout]);

  return {
    menuBarSettings,
    setContentMaxWidth,
    setLineHeight,
    setFontScale,
  };
}

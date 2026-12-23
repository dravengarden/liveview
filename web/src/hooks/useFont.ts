import { useAtom } from "@effect/atom-react";
import { useEffect } from "react";
import { getFontPreset } from "@/fonts";
import { readingFont } from "@/settings/settings.model.ts";

interface UseFontResult {
  fontId: string;
  setFont: (id: string) => void;
}

/**
 * Reading-font selection. Applies the chosen font to the reading surface via
 * the `--lv-reading-font` CSS variable and lazily loads its faces (the
 * @fontsource woff2 are fetched only when a font is first selected).
 */
export function useFont(): UseFontResult {
  const [fontId, setFont] = useAtom(readingFont);

  useEffect(() => {
    const preset = getFontPreset(fontId);
    document.documentElement.style.setProperty(
      "--lv-reading-font",
      preset.stack,
    );
    void preset.load();
  }, [fontId]);

  return { fontId, setFont };
}

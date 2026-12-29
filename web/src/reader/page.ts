// The browser page around the reader: its title and font size, the desktop
// keyboard, coming back from the background, and the native home-screen widget.

import type { Context } from "effect";
import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import { remoteUrl } from "@/apiBase";
import { onConnectivityChange, readingOffline } from "@/connectivity";
import { nativeWidgetPublish } from "@/native-audio";
import { startForegroundRepaint } from "./foreground-repaint.ts";
import { widgetItems } from "./progress.domain.ts";
import { listenForStatusBarTap, scrollReaderBottom, statusBarTap } from "./status-bar-scroll.ts";
import type { ReaderPage as ReaderPageTag } from "./reader.service.ts";

export type ReaderPage = Context.Service.Shape<typeof ReaderPageTag> & {
  /** Reads cannot reach the server; notifies on a change only. */
  readonly offline: ReadableStore<boolean>;
};

const matches = (query: string): boolean =>
  typeof matchMedia === "function" && matchMedia(query).matches;

export function createReaderPage(): ReaderPage {
  const resumes = memoryStore(0);
  const offline = memoryStore(readingOffline());

  const startResumes = (): () => void => {
    let frame = 0;
    // One frame later, so layout has settled after the page came back.
    const resumed = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => resumes.set((n) => n + 1));
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") resumed();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", resumed);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", resumed);
    };
  };

  return {
    setTitle: (title) => {
      document.title = title;
    },
    // Scale the root <html> font-size, so every rem/em surface tracks the
    // setting — the reading prose AND the MUI-Typography chrome. Fixed-px chrome
    // (nav/icon buttons, the settings gear) stays put; px layout (spacing,
    // safe-area insets) is unaffected, so the responsive tiers hold.
    setFontScale: (scale) => {
      document.documentElement.style.fontSize = `${scale * 100}%`;
    },
    // The native bridge is absent in browsers and becomes a no-op on Personal
    // Team builds without App Group access; the extension retains its direct
    // server fallback there.
    publishWidget: (books, progress) => {
      nativeWidgetPublish({
        serverURL: remoteUrl(""),
        items: widgetItems(books, progress).map(({ book, progress }) => ({
          label: book.label,
          slug: book.slug,
          progress,
          coverURL: remoteUrl(`/api/cover?book=${encodeURIComponent(book.slug)}`),
        })),
      });
    },
    coarsePointer: matches("(pointer: coarse)"),
    appleKeyboard: /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent),
    listenKeys: (handle) => {
      // A precise pointer + hover ⇒ a real keyboard/mouse. Touch never matches.
      const desktop = matchMedia("(pointer: fine) and (hover: hover)");
      const onKey = (e: KeyboardEvent): void => {
        if (!desktop.matches) return;
        // Never hijack typing (shelf search, settings inputs, contenteditable).
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
        ) return;
        if (handle(e)) e.preventDefault();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    },
    resumes,
    offline,
    statusBarTap,
    scrollReaderBottom,
    start: () => {
      const update = (): void => offline.set(readingOffline());
      update();
      const stops = [
        startForegroundRepaint(),
        startResumes(),
        onConnectivityChange(update),
        listenForStatusBarTap(),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

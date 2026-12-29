// The libraries behind the document viewers. Each loads on demand from the
// app's own assets (no CDN), except Excalidraw, which only exists where the
// host page provides it.

import { Effect, type Scope } from "effect";
import type { ComponentType, ReactNode } from "react";
import { remoteUrl } from "@/apiBase";
import type { ExcalidrawData } from "@/components/viewers/excalidraw.domain.ts";
import type { Typeset } from "@/components/viewers/latex.domain.ts";
import { readingOffline } from "@/connectivity.ts";
import { ensureScript, ensureStyle, publicAsset } from "@/ensureAsset";
import { fileType, storedFile } from "@/replica/mod.ts";
import { replicaUsable } from "@/replica/policy.ts";
import { elementsLackSession, sessionBlobUrl } from "@/session-media.ts";
import type { Attach } from "./dom-host.ts";
import { FileUnavailable, type OpenFile } from "./reader.service.ts";
import "./enrich.ts"; // declares window.katex and window.hljs

declare global {
  interface Window {
    ExcalidrawLib?: {
      Excalidraw: ComponentType<{
        initialData: {
          elements: readonly unknown[];
          appState: { viewBackgroundColor: string; theme: string };
        };
        viewModeEnabled: boolean;
        zenModeEnabled: boolean;
        gridModeEnabled: boolean;
      }>;
    };
    React?: typeof import("react");
    ReactDOM?: {
      createRoot: (container: Element) => {
        render: (element: ReactNode) => void;
        unmount: () => void;
      };
    };
  }
}

/** The file route for a document. Absolute in the bundled native shell: a
 *  relative URL would resolve against the lvsync:// document origin, which does
 *  not serve /api/raw. */
const fileUrl = (path: string): string => remoteUrl(`/api/raw?path=${encodeURIComponent(path)}`);

/** The open file for an element: the stored copy, or its address. In an app that
 *  signs in, the element cannot ask for it itself, and the file arrives as a blob. */
export function openFile(
  path: string,
): Effect.Effect<OpenFile, FileUnavailable, Scope.Scope> {
  const signedIn = elementsLackSession();
  // A blob is shown apart from the page, and a browser's PDF viewer refuses to
  // run there. Only an image is always as good from this device.
  const fromDevice = replicaUsable() &&
    (signedIn || readingOffline() || fileType(path).startsWith("image/"));
  if (!signedIn && !fromDevice) return Effect.succeed({ url: fileUrl(path), blob: false });
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: async (): Promise<OpenFile> => {
        const stored = fromDevice ? await storedFile(path) : undefined;
        if (stored) return { url: URL.createObjectURL(stored), blob: true };
        return signedIn
          ? { url: await sessionBlobUrl(fileUrl(path)), blob: true }
          : { url: fileUrl(path), blob: false };
      },
      catch: (cause) => new FileUnavailable({ cause }),
    }),
    ({ url, blob }) => Effect.sync(() => blob && URL.revokeObjectURL(url)),
  );
}

/** KaTeX, when it is already on the page. */
export function loadedTypesetter(): Typeset | null {
  const { katex } = window;
  return katex
    ? (tex, display) => katex.renderToString(tex, { displayMode: display, throwOnError: false })
    : null;
}

export async function loadTypesetter(): Promise<Typeset> {
  await Promise.all([
    ensureScript(publicAsset("/katex/katex.min.js")),
    ensureStyle(publicAsset("/katex/katex.min.css")),
  ]);
  const typeset = loadedTypesetter();
  if (!typeset) throw new Error("KaTeX loaded without registering itself");
  return typeset;
}

/** Highlights the element it is attached to; plain when unavailable. Each
 *  source has its own callback, so new text is highlighted again. */
export function highlightCode(_source: string): Attach<HTMLElement> {
  return (el) => {
    if (el === null) return;
    void ensureScript(publicAsset("/highlight.min.js"))
      .then(() => {
        el.removeAttribute("data-highlighted");
        window.hljs?.highlightElement(el);
      })
      .catch(() => {
        // unavailable — leave the code unhighlighted.
      });
  };
}

/** Draws into the element it is attached to; null without the library. */
export function excalidrawDrawing(data: ExcalidrawData, dark: boolean): Attach<HTMLElement> | null {
  const { ExcalidrawLib, React, ReactDOM } = window;
  if (!ExcalidrawLib) return null;
  return (el) => {
    if (el === null || !React || !ReactDOM) return undefined;
    const root = ReactDOM.createRoot(el);
    root.render(React.createElement(ExcalidrawLib.Excalidraw, {
      initialData: {
        elements: data.elements ?? [],
        appState: {
          viewBackgroundColor: data.appState?.viewBackgroundColor ?? (dark ? "#1e1e1e" : "#ffffff"),
          theme: dark ? "dark" : "light",
        },
      },
      viewModeEnabled: true,
      zenModeEnabled: true,
      gridModeEnabled: false,
    }));
    return () => root.unmount();
  };
}

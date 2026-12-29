// The open chapter as each document viewer shows it.

import { tracked } from "@construct/runtime";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { serviceAtom, storeAtom } from "@/app/store-atom.ts";
import { AppRuntime } from "@/app-runtime.ts";
import { csvTable } from "@/components/viewers/csv.domain.ts";
import { parseExcalidraw } from "@/components/viewers/excalidraw.domain.ts";
import { formatJson } from "@/components/viewers/json.domain.ts";
import { latexHtml } from "@/components/viewers/latex.domain.ts";
import { resolveTheme } from "@/settings/settings.domain.ts";
import { DevicePreferences } from "@/settings/settings.service.ts";
import { isDarkTheme } from "@/types/settings.domain";
import { DocumentRenderers, ReaderNavigation } from "./reader.service.ts";

const documentRenderers = serviceAtom("document renderers", DocumentRenderers);

const location = storeAtom("document location", Effect.map(ReaderNavigation, (s) => s.location));
const chapter = storeAtom("document chapter", Effect.map(ReaderNavigation, (s) => s.chapter));
const content = Atom.make((get) => get(chapter).content);

const variant = storeAtom("document theme", Effect.map(DevicePreferences, (s) => s.themeVariant));
const mode = storeAtom("document theme mode", Effect.map(DevicePreferences, (s) => s.themeMode));
const systemDark = storeAtom("document scheme", Effect.map(DevicePreferences, (s) => s.systemDark));
const dark = Atom.make((get) =>
  isDarkTheme(resolveTheme({ variant: get(variant), mode: get(mode) }, get(systemDark)))
);

/** Where the browser loads the open file from, for viewers that embed it. */
const openPath = Atom.make((get) => get(location).path ?? "");
const openedFile = AppRuntime.atom((get) => {
  const path = get(openPath);
  return tracked("open file", Effect.flatMap(DocumentRenderers, (s) => s.openFile(path)));
});
export const openFile = Atom.make((get) => {
  const file = get(openedFile);
  if (file.waiting) return { state: "loading" } as const;
  if (AsyncResult.isSuccess(file)) return { state: "ready", ...file.value } as const;
  return AsyncResult.isFailure(file)
    ? { state: "failed" } as const
    : { state: "loading" } as const;
});

export const csvDocument = Atom.make((get) => csvTable(get(content)));
export const jsonDocument = Atom.make((get) => formatJson(get(content)));

export const typstDocument = Atom.make((get) => {
  const source = get(content);
  return { source, highlightCode: get(documentRenderers).highlightCode(source ?? "") };
});

const typesetter = AppRuntime.atom(
  tracked("load typesetter", Effect.flatMap(DocumentRenderers, (s) => s.typesetter)),
);
export const latexDocument = Atom.make((get) => {
  const source = get(content);
  const typeset = get(typesetter);
  if (!source) return { state: "loading" } as const;
  if (AsyncResult.isSuccess(typeset)) {
    return { state: "ready", html: latexHtml(source, typeset.value), dark: get(dark) } as const;
  }
  return AsyncResult.isFailure(typeset)
    ? { state: "raw", source } as const
    : { state: "typesetting" } as const;
});

export const excalidrawDocument = Atom.make((get) => {
  const source = get(content);
  if (!source) return { state: "loading" } as const;
  const drawing = parseExcalidraw(source);
  if (drawing === null) return { state: "invalid" } as const;
  const mountDrawing = get(documentRenderers).drawing(drawing, get(dark));
  return mountDrawing
    ? { state: "ready", mountDrawing } as const
    : { state: "unavailable", elements: drawing.elements?.length ?? 0 } as const;
});

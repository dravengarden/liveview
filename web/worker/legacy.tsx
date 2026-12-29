import { Control } from "./control.tsx";
import { createRoot } from "react-dom/client";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { applyAction, buildSpec, computeValues, initialState, kernelOf, type InteractiveAction } from "liveview-renderer/expression";
import type { ControlStore } from "liveview-renderer/client";
import { BlocksView } from "../src/components/viewers/interactive-view/blocks.view.tsx";
import { parseInteractiveDocument, resolveDocument } from "../src/components/viewers/interactive-view/resolve.domain.ts";

export function mount(host: HTMLElement, store?: ControlStore) {
  const parsed = parseInteractiveDocument(host.dataset["view"] ?? null);
  if (!parsed.ok) return;
  const doc = parsed.doc;
  const block = host.dataset["block"]!;
  const spec = buildSpec(doc);
  let state = initialState(spec);
  const saved = store?.load(block);
  for (const [signal, initial] of Object.entries(state.base)) {
    const encoded = saved?.[signal];
    if (typeof encoded !== "string") continue;
    try {
      const value: unknown = JSON.parse(encoded);
      if (Array.isArray(initial) ? Array.isArray(value) : typeof initial === typeof value) {
        state = applyAction(spec, state, { type: "set", signal, value });
      }
    } catch {
      // Ignore a damaged stored value without losing the remaining controls.
    }
  }
  const container = host.ownerDocument.createElement("div");
  container.dataset["live"] = "";
  const root = createRoot(container);
  const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
  const scheme = host.closest("[data-color-scheme]");
  function themeOf() {
    return createTheme({ palette: { mode: scheme?.getAttribute("data-color-scheme") === "dark" ? "dark" : "light" } });
  }
  let theme = themeOf();
  const controls = host.querySelector("[data-initial]") ? { Control } : {};
  let frame = 0;
  function onAction(action: InteractiveAction) {
    state = applyAction(spec, state, action);
    if (!frame) frame = requestAnimationFrame(draw);
    if (store && action.type !== "plotResized") {
      const entries = Object.entries(state.base).map(([name, value]) => [name, JSON.stringify(value)]);
      store.save(block, Object.fromEntries(entries));
    }
  }
  function draw() {
    frame = 0;
    const kernel = kernelOf(spec, state.base, computeValues(spec, state.base));
    const blocks = resolveDocument(doc, kernel, state.drafts);
    root.render(<ThemeProvider theme={theme}>
      <BlocksView {...controls} blocks={blocks} plotVersions={state.plotVersions} onAction={onAction} resumes={0} coarsePointer={coarsePointer} />
    </ThemeProvider>);
  }
  const observer = new MutationObserver(() => {
    theme = themeOf();
    if (!frame) frame = requestAnimationFrame(draw);
  });
  if (scheme) observer.observe(scheme, { attributes: true, attributeFilter: ["data-color-scheme"] });
  host.append(container);
  draw();
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    root.unmount();
    container.remove();
  };
}

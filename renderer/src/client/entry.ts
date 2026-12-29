/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import type { ControlStore } from "./store.ts";
export type { ControlStore } from "./store.ts";
import { builtins } from "../catalog/client.gen.ts";

export type Behaviour = (root: ParentNode) => () => void;

export type Behaviours = Readonly<Record<string, (element: HTMLElement, root: ParentNode, store?: ControlStore) => () => void>>;

const isLegacy = (extra: Behaviours | readonly Behaviour[]): extra is readonly Behaviour[] => Array.isArray(extra);

/** One installation per mounted page. The host calls the returned disposer on unmount. */
export function enhance(root: ParentNode, extra: Behaviours | readonly Behaviour[] = {}, store?: ControlStore): () => void {
  const cleanups = [...root.querySelectorAll<HTMLButtonElement>("button[data-copy-code]")].map(installCopy);
  const versions: Behaviours = isLegacy(extra) ? builtins : { ...builtins, ...extra };
  for (const node of root.querySelectorAll<HTMLElement>("[data-component]")) {
    const key = node.getAttribute("data-component")!;
    const install = Object.hasOwn(versions, key) && versions[key];
    if (install) {
      try {
        cleanups.push(install(node, root, store));
      } catch {
        // Keep the static view and start the other components.
      }
    }
  }
  if (isLegacy(extra)) for (const install of extra) cleanups.push(install(root));
  return () => {
    while (cleanups.length) {
      try {
        cleanups.pop()?.();
      } catch {
        // A broken extension must not strand the other mounted components.
      }
    }
  };
}

function installCopy(button: HTMLButtonElement): () => void {
  const original = button.textContent;
  const view = button.ownerDocument.defaultView;
  let timer: number | undefined;
  let attempt = 0;
  const click = async () => {
    view?.clearTimeout(timer);
    const current = ++attempt;
    const code = button.closest("[data-code]")?.querySelector("pre code");
    if (!code) return;
    const copied = await copy(button.ownerDocument, code.textContent ?? "");
    if (current !== attempt) return;
    button.textContent = button.getAttribute(copied ? "data-copied" : "data-failed");
    timer = view?.setTimeout(reset, 1800);
  };
  const reset = () => {
    attempt++;
    button.textContent = original;
  };
  button.hidden = false;
  button.addEventListener("click", click);
  return () => {
    view?.clearTimeout(timer);
    reset();
    button.hidden = true;
    button.removeEventListener("click", click);
  };
}

async function copy(doc: Document, value: string): Promise<boolean> {
  const clipboard = doc.defaultView?.navigator.clipboard;
  if (clipboard) {
    try {
      await clipboard.writeText(value);
      return true;
    } catch {
      // The user gesture can still copy a selection when clipboard access is denied.
    }
  }
  const focused = doc.activeElement;
  const field = doc.createElement("textarea");
  field.style.cssText = "position:fixed;top:0;left:-10000px";
  field.value = value;
  doc.body.append(field);
  try {
    field.select();
    return doc.execCommand?.("copy") ?? false;
  } finally {
    field.remove();
    if (focused && "focus" in focused && typeof focused.focus === "function") focused.focus({ preventScroll: true });
  }
}

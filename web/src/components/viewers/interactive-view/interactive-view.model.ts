import { Atom } from "effect/reactivity";
import {
  applyAction,
  buildSpec,
  computeValues,
  initialState,
  type InteractiveAction,
  kernelOf,
} from "./kernel.domain.ts";
import { type ResolvedBlock, resolveDocument } from "./resolve.domain.ts";
import type { Document } from "./types.domain.ts";

export interface MountedDocument {
  readonly blocks: Atom.Atom<readonly ResolvedBlock[]>;
  readonly plotVersions: Atom.Atom<Readonly<Record<string, number>>>;
  readonly act: Atom.Writable<void, InteractiveAction>;
}

/** The atoms of one mounted document. Call once per mount: the signals start
 *  from their `init`s and two copies of a document never share them. */
export function mountDocument(doc: Document): MountedDocument {
  const spec = buildSpec(doc);
  const state = Atom.make(initialState(spec));
  // Split so that typing or a resize does not recompute the derived cells.
  const base = Atom.make((get) => get(state).base);
  const drafts = Atom.make((get) => get(state).drafts);
  const kernel = Atom.make((get) => {
    const signals = get(base);
    return kernelOf(spec, signals, computeValues(spec, signals));
  });
  return {
    blocks: Atom.make((get) => resolveDocument(doc, get(kernel), get(drafts))),
    plotVersions: Atom.make((get) => get(state).plotVersions),
    act: Atom.writable(
      () => undefined,
      (ctx, action: InteractiveAction) => ctx.set(state, applyAction(spec, ctx.get(state), action)),
    ),
  };
}

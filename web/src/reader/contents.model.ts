import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { serviceAtom } from "@/app/store-atom.ts";
import { Contents, type ContentsPane } from "./reader.service.ts";

/** One mounted contents list; its open folders live as long as it does. */
export function mountContents(): {
  readonly pane: Atom.Atom<ContentsPane>;
  readonly expanded: Atom.Atom<ReadonlySet<string>>;
} {
  const pane = serviceAtom("open contents", Effect.map(Contents, (s) => s.open()));
  return {
    pane,
    expanded: Atom.make((get) => {
      const store = get(pane).expanded;
      get.addFinalizer(store.subscribe(() => get.setSelf(store.get())));
      return store.get();
    }),
  };
}

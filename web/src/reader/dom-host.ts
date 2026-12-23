// How imperative DOM work is attached to a View without an unlayered component.
//
// The View renders plain markup and puts a `ref` callback on one element. The
// callback comes from a Service, built for one `input`. When the input changes
// the callback is a new function, so React detaches the old one and attaches the
// new one in the same commit; the host treats that as an update of the element
// it already owns. Only a detach that no attach follows is an unmount.

/** A ref callback whose cleanup React calls on detach. */
export type Attach<E extends Element> = (element: E | null) => void | (() => void);

export function domHost<E extends Element, Input>(host: {
  /** The element is in the document and its markup is committed. */
  update: (element: E, input: Input) => void;
  unmount: () => void;
}): (input: Input) => Attach<E> {
  let owned: E | null = null;
  let attached = false;
  const release = (): void => {
    if (owned === null) return;
    owned = null;
    host.unmount();
  };
  return (input) => (element) => {
    if (element === null) return undefined;
    if (owned !== element) release();
    owned = element;
    attached = true;
    host.update(element, input);
    return () => {
      attached = false;
      queueMicrotask(() => {
        if (!attached) release();
      });
    };
  };
}

export interface Reaction {
  /** Runs again only when one of these changes. */
  readonly on: readonly unknown[];
  readonly run: () => void | (() => void);
}

/** An ordered list of side effects, each with its own inputs. A change first
 *  cleans up every affected effect, then runs them in order. */
export function createReactions(): {
  settle: (reactions: readonly Reaction[]) => void;
  dispose: () => void;
} {
  let current: { on: readonly unknown[]; cleanup: void | (() => void) }[] = [];
  return {
    settle: (reactions) => {
      const changed = reactions.map((next, i) => {
        const before = current[i];
        return before === undefined || next.on.some((value, j) => !Object.is(value, before.on[j]));
      });
      const previous = current;
      previous.forEach((before, i) => {
        if (changed[i] && before.cleanup) before.cleanup();
      });
      current = reactions.map((next, i) => previous[i] ?? { on: next.on, cleanup: undefined });
      reactions.forEach((next, i) => {
        if (changed[i]) current[i] = { on: next.on, cleanup: next.run() };
      });
    },
    dispose: () => {
      const previous = current;
      current = [];
      for (const before of previous) before.cleanup?.();
    },
  };
}

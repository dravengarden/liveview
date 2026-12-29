import { enhance as start, type Behaviours, type Behaviour, type ControlStore } from "liveview-renderer/client";

function install(host: HTMLElement, _root: ParentNode, store?: ControlStore) {
  let dispose: (() => void) | undefined;
  let stopped = false;
  let observer: IntersectionObserver | undefined;
  const load = async () => {
    if (stopped) return;
    observer?.disconnect();
    try {
      const { mount } = await import("./legacy.tsx");
      if (!stopped) dispose = mount(host, store);
    } catch {
      // Keep the complete static table if the client cannot start.
    }
  };
  if (typeof IntersectionObserver === "undefined") void load();
  else {
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void load();
    }, { rootMargin: "400px" });
    observer.observe(host);
  }
  return () => {
    stopped = true;
    observer?.disconnect();
    dispose?.();
  };
}

export function enhance(root: ParentNode, extra: Behaviours | readonly Behaviour[] = {}, store?: ControlStore) {
  const views = { "interactive-view@1": install };
  if (!Array.isArray(extra)) return start(root, { ...views, ...extra } as Behaviours, store);
  const stop = start(root, views, store);
  const cleanups = extra.map(run => run(root));
  return () => {
    cleanups.reverse().forEach(cleanup => cleanup());
    stop();
  };
}

import { enhance as start, type Behaviours, type Behaviour, type ControlStore } from "liveview-renderer/client";

// This constant comes only from the verified publication module. A book
// supplies JSON for the controls and can never supply executable bytes.
declare const VIEWER_GZIP: string;
type Viewer = typeof import("./legacy.tsx");
let pending: Promise<Viewer> | undefined;

async function loadViewer(): Promise<Viewer> {
  const binary = atob(VIEWER_GZIP);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const code = await new Response(stream).arrayBuffer();
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    return await import(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function install(host: HTMLElement, _root: ParentNode, store?: ControlStore) {
  let dispose: (() => void) | undefined;
  let stopped = false;
  let observer: IntersectionObserver | undefined;
  const load = async () => {
    if (stopped) return;
    observer?.disconnect();
    try {
      const { mount } = await (pending ??= loadViewer());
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

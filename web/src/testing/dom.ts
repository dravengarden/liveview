import { GlobalRegistrator } from "@happy-dom/global-registrator";

/** Run a test inside a browser-like document. Bun runs every test file in one
 *  process, so the globals are always removed again; import React DOM and any
 *  module that touches the DOM on load inside `run`. */
export async function withDocument(run: () => Promise<void>): Promise<void> {
  GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await run();
  } finally {
    // The page is closed: what its queue still holds is not for the next test.
    const { closeSyncQueue } = await import("../syncQueue.ts");
    closeSyncQueue();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    await GlobalRegistrator.unregister();
  }
}

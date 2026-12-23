import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef } from "react";
import { liveUpdates } from "@/sync/sync.model.ts";
import type { LiveUpdateHandlers } from "@/sync/sync.service.ts";

/** Keep the live channel open for as long as the caller is mounted. */
export function useWebSocket(handlers: LiveUpdateHandlers): void {
  const { open } = useAtomValue(liveUpdates);
  // Message consumers can change as App state changes. Keep the latest ones in
  // a ref so those renders never tear down the transport: a LiveView page owns
  // exactly one socket for its entire mounted lifetime.
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() =>
    open({
      onContentUpdate: (...update) => latest.current.onContentUpdate(...update),
      onTreeUpdate: (tree) => latest.current.onTreeUpdate(tree),
    }), [open]);
}

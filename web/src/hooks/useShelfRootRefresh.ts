import { useEffect } from "react";
import { watchShelfRoot } from "@/library/shelf-root-watch.ts";

/** Refresh the shelf when the server deploys, while the app shell is mounted. */
export function useShelfRootRefresh(refreshShelf: () => Promise<void>): void {
  useEffect(() => watchShelfRoot(refreshShelf), [refreshShelf]);
}

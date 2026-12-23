import { Layer } from "effect";
import type { SyncServices } from "./sync.service.ts";

/** Every Live layer of the sync feature, merged; `main.tsx` already seeds it. */
export const SyncLive: Layer.Layer<SyncServices> = Layer.empty;

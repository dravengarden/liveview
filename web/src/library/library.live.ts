import { Layer } from "effect";
import type { LibraryServices } from "./library.service.ts";

/** Every Live layer of the library feature, merged; `main.tsx` already seeds it. */
export const LibraryLive: Layer.Layer<LibraryServices> = Layer.empty;

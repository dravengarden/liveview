import { Layer } from "effect";
import type { ReaderServices } from "./reader.service.ts";

/** Every Live layer of the reader feature, merged; `main.tsx` already seeds it. */
export const ReaderLive: Layer.Layer<ReaderServices> = Layer.empty;

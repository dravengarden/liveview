import { tracked } from "@construct/runtime";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import { storeAtom } from "@/app/store-atom.ts";
import { whileMounted } from "@/sync/while-mounted.ts";
import type { NativeReleaseSource } from "./native-release.domain.ts";
import { NativeRelease } from "./native-release.service.ts";

export const nativeReleaseOffered = storeAtom(
  "native release",
  Effect.map(NativeRelease, (s) => s.offer),
);
/** Mount it to keep checking one published manifest. */
export const watchNativeRelease = Atom.family((source: NativeReleaseSource) =>
  whileMounted("check the native release", Effect.map(NativeRelease, (s) => s.watch(source)))
);
export const dismissNativeRelease = AppRuntime.fn((appId: string) =>
  tracked("dismiss native release", Effect.flatMap(NativeRelease, (s) => s.dismiss(appId)))
);
/** A failure means the store has to be opened by hand. */
export const openNativeStore = AppRuntime.fn((url: string) =>
  tracked("open native store", Effect.flatMap(NativeRelease, (s) => s.openStore(url)))
);

import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { storeAtom, writableStoreAtom } from "@/app/store-atom.ts";
import type { Theme } from "@/types/settings.domain";
import { resolveTheme } from "./settings.domain.ts";
import { DevicePreferences } from "./settings.service.ts";

export const readingLayout = writableStoreAtom(
  "reading layout",
  Effect.map(DevicePreferences, (s) => s.readingLayout),
);
export const readingFont = writableStoreAtom(
  "reading font",
  Effect.map(DevicePreferences, (s) => s.readingFont),
);
export const themeVariant = writableStoreAtom(
  "theme variant",
  Effect.map(DevicePreferences, (s) => s.themeVariant),
);
export const themeMode = writableStoreAtom(
  "theme mode",
  Effect.map(DevicePreferences, (s) => s.themeMode),
);
const systemDark = storeAtom(
  "system colour scheme",
  Effect.map(DevicePreferences, (s) => s.systemDark),
);

/** The resolved flat theme. An OS scheme change does not notify its readers
 *  while the reader has pinned light or dark. */
export const theme: Atom.Atom<Theme> = Atom.make((get) =>
  resolveTheme({ variant: get(themeVariant), mode: get(themeMode) }, get(systemDark))
);

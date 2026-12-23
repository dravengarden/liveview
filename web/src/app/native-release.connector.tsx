import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { NativeReleaseUpdatePrompt } from "@/shell";
import { nativeReleaseSource } from "./connection.model.ts";

/** Points to the store when a newer native app was released. */
export function NativeReleaseConnector(): ReactNode {
  const source = useAtomValue(nativeReleaseSource);
  return source && <NativeReleaseUpdatePrompt {...source} />;
}

import type { ReadableStore } from "@/_store/store.domain.ts";
import { onRemoteChange, remoteUrl } from "@/apiBase.ts";
import type { NativeReleaseSource } from "@/shell/native-release.domain.ts";

/** The release channel this build was configured with. Its manifest is served by
 *  the current remote, which a background probe may change after launch. */
export function nativeReleaseSource(
  appId: string | undefined,
  manifest: string | undefined,
): ReadableStore<NativeReleaseSource | null> {
  const id = appId?.trim();
  const path = manifest?.trim();
  if (!id || !path) return { get: () => null, subscribe: () => () => undefined };
  let source: NativeReleaseSource = { appId: id, manifestUrl: remoteUrl(path) };
  return {
    get: () => {
      const manifestUrl = remoteUrl(path);
      if (manifestUrl !== source.manifestUrl) source = { appId: id, manifestUrl };
      return source;
    },
    subscribe: (listener) => onRemoteChange(() => listener()),
  };
}

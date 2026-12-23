// The native release check: the installed version, the published manifest, the
// remembered dismissal, and the way out to the store.

import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import {
  type NativeReleaseOffer,
  nativeReleaseOffer,
  type NativeReleaseSource,
  validNativeReleaseManifest,
} from "./native-release.domain.ts";

type TauriGlobal = {
  app?: { getVersion?: () => Promise<string> };
  opener?: { openUrl?: (url: string) => Promise<void> };
  core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
};

const UPDATE_PROTOCOLS = new Set(["https:", "itms-beta:", "itms-apps:"]);

function tauri(): TauriGlobal | undefined {
  return (globalThis as { __TAURI__?: TauriGlobal }).__TAURI__;
}

export async function getNativeAppVersion(): Promise<string | null> {
  const api = tauri();
  if (api?.app?.getVersion) {
    try {
      return await api.app.getVersion();
    } catch {
      return null;
    }
  }
  if (api?.core?.invoke) {
    try {
      const version = await api.core.invoke("plugin:app|version");
      return typeof version === "string" ? version : null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function openNativeReleaseUrl(url: string): Promise<void> {
  const parsed = new URL(url);
  if (!UPDATE_PROTOCOLS.has(parsed.protocol)) throw new Error("Unsupported update URL");
  const api = tauri();
  if (api?.opener?.openUrl) {
    try {
      await api.opener.openUrl(parsed.href);
      return;
    } catch {
      // Shells released before the scoped opener capability reject every URL.
    }
  }
  if (api?.core?.invoke) {
    try {
      await api.core.invoke("plugin:opener|open_url", { url: parsed.href });
      return;
    } catch {
      // Same: an older shell's opener scope is empty.
    }
  }
  // Never navigate the shell's only WebView to a web page: that would replace
  // the reader with no way back. Only store-specific schemes, which WebKit hands
  // to iOS without leaving the current document, may use this fallback.
  if (parsed.protocol === "https:") throw new Error("Opener unavailable");
  globalThis.location.href = parsed.href;
}

const dismissedKey = (appId: string): string => `native-release-dismissed:${appId}`;

export interface NativeReleaseCheck extends NativeReleaseSource {
  readonly getCurrentVersion: () => Promise<string | null>;
}

export interface NativeReleasePrompt {
  /** The release on offer. A later check that finds nothing keeps it. */
  readonly offer: ReadableStore<NativeReleaseOffer | null>;
  /** Check now and whenever the app returns to the foreground. */
  readonly watch: (check: NativeReleaseCheck) => () => void;
  /** Do not offer this release again. A mandatory one cannot be dismissed. */
  readonly dismiss: (appId: string) => void;
}

export function createNativeReleasePrompt(): NativeReleasePrompt {
  const offer = memoryStore<NativeReleaseOffer | null>(null);
  return {
    offer,
    watch: ({ appId, manifestUrl, getCurrentVersion }) => {
      let active = true;
      const check = async (): Promise<void> => {
        const current = await getCurrentVersion();
        if (!current || !active) return;
        try {
          const response = await globalThis.fetch(manifestUrl, { cache: "no-store" });
          if (!response.ok) return;
          const manifest: unknown = await response.json();
          if (!active || !validNativeReleaseManifest(manifest, appId)) return;
          const dismissed = globalThis.localStorage?.getItem(dismissedKey(appId)) ?? null;
          const found = nativeReleaseOffer(current, manifest, dismissed);
          if (found) offer.set(found);
        } catch {
          // Update discovery must never block launch or the working offline shell.
        }
      };
      void check();
      const onVisible = (): void => {
        if (globalThis.document?.visibilityState === "visible") void check();
      };
      globalThis.document?.addEventListener("visibilitychange", onVisible);
      return () => {
        active = false;
        globalThis.document?.removeEventListener("visibilitychange", onVisible);
      };
    },
    dismiss: (appId) => {
      const current = offer.get();
      if (current === null || current.mandatory) return;
      globalThis.localStorage?.setItem(dismissedKey(appId), current.latestVersion);
      offer.set(null);
    },
  };
}

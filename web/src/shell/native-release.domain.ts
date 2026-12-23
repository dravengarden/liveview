// The rules of the native release prompt: which manifest is trusted, which
// version is newer, and what the reader is offered.

export type NativeReleaseChannelKind = "testflight" | "app_store";

export interface NativeReleaseChannel {
  readonly kind: NativeReleaseChannelKind;
  readonly url: string;
  readonly label?: string;
}

export interface NativeReleaseManifest {
  readonly schema_version: 1;
  readonly app_id: string;
  readonly latest_version: string;
  readonly minimum_version?: string;
  readonly release_notes?: string;
  readonly preferred_channel?: NativeReleaseChannelKind;
  readonly channels: readonly NativeReleaseChannel[];
}

/** Where the manifest of one app is published. */
export interface NativeReleaseSource {
  readonly appId: string;
  readonly manifestUrl: string;
}

/** A newer release than the installed one. */
export interface NativeReleaseOffer {
  readonly currentVersion: string;
  readonly latestVersion: string;
  /** The installed version is no longer supported. */
  readonly mandatory: boolean;
  readonly releaseNotes: string | undefined;
  /** The store to open; without one there is nothing to offer. */
  readonly channel: NativeReleaseChannel | undefined;
}

function versionParts(value: string): { core: number[]; prerelease: string[] } | null {
  const match = value.trim().replace(/^v/, "").match(/^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    core: match[1]!.split(".").map(Number),
    prerelease: match[2]?.split(".") ?? [],
  };
}

export function compareNativeVersions(left: string, right: string): number | null {
  const a = versionParts(left);
  const b = versionParts(right);
  if (!a || !b) return null;
  const width = Math.max(a.core.length, b.core.length);
  for (let index = 0; index < width; index += 1) {
    const delta = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (delta !== 0) return Math.sign(delta);
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const preWidth = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < preWidth; index += 1) {
    const av = a.prerelease[index];
    const bv = b.prerelease[index];
    if (av === undefined) return -1;
    if (bv === undefined) return 1;
    if (av === bv) continue;
    const an = /^\d+$/.test(av);
    const bn = /^\d+$/.test(bv);
    if (an && bn) return Math.sign(Number(av) - Number(bv));
    if (an !== bn) return an ? -1 : 1;
    return av.localeCompare(bv) < 0 ? -1 : 1;
  }
  return 0;
}

export function validNativeReleaseManifest(
  value: unknown,
  appId: string,
): value is NativeReleaseManifest {
  if (!value || typeof value !== "object") return false;
  const manifest = value as Partial<NativeReleaseManifest>;
  return manifest.schema_version === 1 && manifest.app_id === appId &&
    typeof manifest.latest_version === "string" && Array.isArray(manifest.channels) &&
    manifest.channels.every((channel) =>
      !!channel && typeof channel === "object" &&
      (channel.kind === "testflight" || channel.kind === "app_store") &&
      typeof channel.url === "string"
    );
}

/** What `manifest` offers an app at `currentVersion`, or null for nothing. A
 *  release the reader dismissed stays quiet unless it became mandatory. */
export function nativeReleaseOffer(
  currentVersion: string,
  manifest: NativeReleaseManifest,
  dismissedVersion: string | null,
): NativeReleaseOffer | null {
  const comparison = compareNativeVersions(currentVersion, manifest.latest_version);
  if (comparison === null || comparison >= 0) return null;
  const mandatory = Boolean(manifest.minimum_version) &&
    compareNativeVersions(currentVersion, manifest.minimum_version!) === -1;
  if (!mandatory && dismissedVersion === manifest.latest_version) return null;
  return {
    currentVersion,
    latestVersion: manifest.latest_version,
    mandatory,
    releaseNotes: manifest.release_notes,
    channel: manifest.channels.find((item) => item.kind === manifest.preferred_channel) ??
      manifest.channels[0],
  };
}

/** Names the store in the primary button. */
export function nativeReleaseChannelLabel(channel: NativeReleaseChannel): string {
  return channel.label ?? (channel.kind === "testflight" ? "Open TestFlight" : "View in App Store");
}

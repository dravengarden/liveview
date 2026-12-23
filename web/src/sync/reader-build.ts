// The running web build's content hash, taken from the entry chunk's file name.
// The native app version is static, so on a device this is the only reliable way
// to tell which web bundle is live, i.e. whether a deploy was picked up.

const ENTRY_SCRIPT = /\/(?:assets\/)?index-/;

export function readerBuildId(scripts: readonly string[]): string {
  const entry = scripts.find((src) => ENTRY_SCRIPT.test(src));
  return (entry && /index-([A-Za-z0-9_-]+)\.js/.exec(entry)?.[1]) ?? "dev";
}

export function runningBuildId(): string {
  return readerBuildId(
    [...document.querySelectorAll<HTMLScriptElement>("script[src]")].map(({ src }) => src),
  );
}

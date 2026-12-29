const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/**
 * Whether a link may go there: a relative address or a known scheme. Browsers
 * ignore control characters and spaces inside a scheme, so this does too.
 */
export function isSafeAddress(address: string): boolean {
  // oxlint-disable-next-line no-control-regex -- they are what must be ignored
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(address.replace(/[\u0000-\u0020]/g, ""))?.[1];
  return scheme === undefined || SAFE_SCHEMES.has(scheme.toLowerCase());
}

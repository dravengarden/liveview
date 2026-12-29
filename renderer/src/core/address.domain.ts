const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/**
 * Whether a link may go there: a relative address or a known scheme. Browsers
 * ignore control characters and spaces inside a scheme, so this does too.
 */
export function isSafeAddress(address: string): boolean {
  const scheme = schemeOf(address);
  return scheme === null || SAFE_SCHEMES.has(scheme);
}

function schemeOf(address: string): string | null {
  // oxlint-disable-next-line no-control-regex -- they are what must be ignored
  const compact = address.replace(/[\u0000-\u0020]/g, "");
  return /^([a-z][a-z0-9+.-]*):/i.exec(compact)?.[1]?.toLowerCase() ?? null;
}

/**
 * The path of a file beside the document, decoded and without `.` and inner `..`,
 * or null if the address goes anywhere else. It may start with `..`.
 */
export function filePath(address: string): string | null {
  const trimmed = address.trim();
  // Browsers read `\` as `/`, so `\\host` would leave the site.
  if (schemeOf(trimmed) !== null || /^\/|[\\\t\n\r]/.test(trimmed)) return null;
  const path: string[] = [];
  for (const typed of trimmed.replace(/[?#].*$/s, "").split("/")) {
    const part = decode(typed);
    if (/[/\\]/.test(part)) return null;
    if (part === "" || part === ".") continue;
    if (part === ".." && path.length > 0 && path.at(-1) !== "..") path.pop();
    else path.push(part);
  }
  return path.length === 0 || path.at(-1) === ".." ? null : path.join("/");
}

/** A `%` that encodes nothing is a character of the name. */
function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

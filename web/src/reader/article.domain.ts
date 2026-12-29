// The pure parts of showing one markdown chapter: link and image resolution,
// Interactive View fences, and the figures the lightbox can open.

/** The edition a chapter is shown in. */
export interface Edition {
  readonly lang: string;
  readonly rendition: string;
}

/** One zoomable figure, in document order. */
export interface Figure {
  readonly src: string;
  readonly alt: string;
  /** Drawn for the active light or dark theme, so the lightbox must not invert it. */
  readonly themed?: boolean;
}

/** A chapter's HTML with its Interactive View fences taken out. */
export interface Published {
  readonly staged?: boolean;
  readonly hash: string;
  readonly lang: string;
  readonly outline: readonly { readonly text: string; readonly block: string }[];
}

export interface ArticleHtml {
  readonly published?: Published | undefined;
  /** One HTML string with an empty placeholder per fence. */
  readonly html: string;
  /** The JSON of each fence; fence `i` belongs in `[data-iv-slot="i"]`. */
  readonly fences: readonly string[];
}

/** Resolve a document-relative reference (a link href or an image src) against
 *  the directory of `currentPath`, using shelf path semantics: a leading "/" is
 *  shelf-root-absolute, "." / ".." segments collapse, the result has no leading
 *  slash. Shared by the in-doc link handler and the image-src rewrite so the two
 *  can't drift. */
export function resolveDocPath(currentPath: string | null, ref: string): string {
  if (ref.startsWith("/")) return ref.slice(1);
  const basePath = currentPath?.split("/").slice(0, -1).join("/") ?? "";
  if (!basePath) return ref;
  const normalized: string[] = [];
  for (const part of `${basePath}/${ref}`.split("/")) {
    if (part === "..") normalized.pop();
    else if (part !== "." && part !== "") normalized.push(part);
  }
  return normalized.join("/");
}

export interface ChapterImage {
  readonly path: string;
  readonly url: string;
  /** The `#…` of the reference; the stylesheet picks the image of a theme by it. */
  readonly fragment: string;
}

/** The file behind a chapter image, and where the server has it.
 *
 *  Book images are authored relative to the chapter (e.g. "assets/x.jpg").
 *  Against the SPA origin those resolve to /assets/*, which is the embedded
 *  bundle route — a 404, so the figure (and its lightbox entry) is blank.
 *  Rewrite doc-relative srcs to the /api/raw file route; its overlay→base
 *  fallback finds the asset under the served lang. Absolute URLs, data:/blob:
 *  URIs and existing /api/ paths need no rewrite (null). A trailing
 *  #only-light/#only-dark fragment is kept so the dual-image CSS switch
 *  (markdown.css) still matches on it. */
export function chapterImage(currentPath: string | null, src: string): ChapterImage | null {
  if (!src || /^(?:https?:|data:|blob:|\/\/|\/api\/)/.test(src)) return null;
  const hash = src.indexOf("#");
  const pathPart = hash >= 0 ? src.slice(0, hash) : src;
  const fragment = hash >= 0 ? src.slice(hash) : "";
  const path = resolveDocPath(currentPath, pathPart);
  return { path, url: `/api/raw?path=${encodeURIComponent(path)}`, fragment };
}

export type LinkTarget =
  /** Leave it to the browser. */
  | { readonly kind: "external" }
  /** A place in the chapter on the page. */
  | { readonly kind: "anchor"; readonly id: string }
  /** Another chapter, at one of its sections if the link names one. */
  | { readonly kind: "chapter"; readonly path: string; readonly section?: string }
  /** A local reference the reader cannot open. */
  | { readonly kind: "none" };

/** The id a `#…` names. The renderer percent-encodes the letters outside ASCII
 *  in a link, but not in the id of the heading. */
function fragmentId(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment; // A lone "%": the author wrote the id as it is.
  }
}

export function linkTarget(currentPath: string | null, href: string): LinkTarget {
  if (href.startsWith("http://") || href.startsWith("https://")) return { kind: "external" };
  const hash = href.indexOf("#");
  const file = hash >= 0 ? href.slice(0, hash) : href;
  const id = hash >= 0 ? fragmentId(href.slice(hash + 1)) : "";
  if (hash === 0) return { kind: "anchor", id };
  if (file.endsWith(".md") || file.endsWith(".markdown")) {
    const path = resolveDocPath(currentPath, file);
    if (id === "") return { kind: "chapter", path };
    return path === currentPath ? { kind: "anchor", id } : { kind: "chapter", path, section: id };
  }
  return { kind: "none" };
}

/** Decode the HTML entities comrak escapes: in a code block, where the raw JSON of
 *  an ` ```interactive-view ` fence is wanted, and in attribute values. */
export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Rewrite server-rendered markdown html so each ` ```interactive-view ` fence
 *  (comrak emits `<pre lang="interactive-view"><code>…escaped JSON…</code></pre>`)
 *  becomes an empty placeholder `<div data-iv-slot="i">`, and return the fence
 *  JSON payloads. The reader renders the html as ONE node (keeping the
 *  single-node structure prose read-along relies on) and React-**portals** each
 *  interactive view into its placeholder. A portal keeps the view inside React's
 *  tree (so it inherits the theme and its updates commit reliably) while its DOM
 *  lives at a stable anchor the imperative markdown passes never touch. */
export function splitFences(html: string): ArticleHtml {
  const fences: string[] = [];
  const processed = html.replace(
    /<pre[^>]*\blang="interactive-view"[^>]*>([\s\S]*?)<\/pre>/g,
    (_full, inner: string) => {
      const code = /<code[^>]*>([\s\S]*?)<\/code>/.exec(inner);
      fences.push(decodeEntities(code ? (code[1] ?? "") : inner));
      return `<div data-iv-slot="${fences.length - 1}" class="lv-interactive-view"></div>`;
    },
  );
  return { html: processed, fences };
}

export interface ArticleInput extends ArticleHtml {
  readonly path: string;
  /** Which edition's images belong to the chapter. */
  readonly edition: Edition;
  /** The id of the section that the link to this chapter named. */
  readonly section?: string | undefined;
  /** Read-aloud was on this chapter when the input was made. */
  readonly narrated: boolean;
}

/** An Interactive View fence and the element it belongs in. */
export interface Embed {
  readonly json: string;
  readonly element: HTMLElement;
}

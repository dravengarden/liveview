// Links and images, the same for Markdown and raw HTML, and the files they need.

import { normalizeUri } from "micromark-util-sanitize-uri";
import { filePath, isSafeAddress } from "./address.domain.ts";
import type { Image, Inline } from "./model.domain.ts";
import type { Place, Report } from "./problem.domain.ts";

/** A file that the page shows and the host must supply. */
export interface Resource {
  /** Relative to the document, decoded, without `.` or inner `..`. */
  readonly path: string;
  /** The content hash that the host gave for it, or null. */
  readonly hash: string | null;
}

/** A host may also provide an offline address and the image's intrinsic size. */
export interface ImageFile {
  readonly hash: string;
  readonly src?: string;
  readonly width: number;
  readonly height: number;
}
export type Files = Readonly<Record<string, string | ImageFile>>;

export interface Units {
  readonly link: (
    link: { readonly url: string; readonly title?: string | null | undefined; readonly bare: boolean },
    children: readonly Inline[],
    place: Place,
  ) => readonly Inline[];
  /** An image from elsewhere is shown as `typed`. */
  readonly image: (image: ImageSource, typed: string, place: Place) => Inline;
  /** Every file so far, once, in the order of first use. */
  readonly resources: () => readonly Resource[];
}

export interface ImageSource {
  readonly url: string;
  /** Null if the author gave none; empty for decoration, in HTML. */
  readonly alt: string | null;
  readonly title?: string | null | undefined;
  readonly width?: number;
  readonly height?: number;
}

export function createUnits(files: Files | undefined, report: Report): Units {
  const resources = new Map<string, Resource>();

  const need = (path: string, place: Place) => {
    const file = files && Object.hasOwn(files, path) ? files[path] : undefined;
    const hash = typeof file === "string" ? file : file?.hash ?? null;
    if (files && hash === null) {
      report("missing-file", place, `There is no file \`${path}\`.`, "Paths are relative to the document.");
    }
    if (!resources.has(path)) resources.set(path, { path, hash });
    return file;
  };

  return {
    link: ({ url, title, bare }, children, place) => {
      // A footnote in a link label must keep its own address and backlink.
      const calls: Inline[] = [];
      const content = withoutLinks(children, calls);
      if (!isSafeAddress(url)) {
        report(
          "unsafe-link",
          place,
          `A link may not go to \`${url}\`.`,
          "Use http, https, mailto, tel or a relative address.",
        );
        return content.concat(calls);
      }
      return [{ kind: "link", href: normalizeUri(url), ...(title ? { title } : {}), bare, children: content }, ...calls];
    },
    image: ({ url, alt, title, width, height }, typed, place) => {
      const path = filePath(url);
      if (path === null) {
        report("remote-file", place, `An image may not come from \`${url}\`.`, "Put the file beside the document.");
        return { kind: "code", text: typed };
      }
      const file = need(path, place);
      const asset = typeof file === "object" ? file : undefined;
      if (asset) {
        width = asset.width;
        height = asset.height;
      }
      if (alt === null) {
        report("image-without-alt", place, `\`${path}\` has no words for who cannot see it.`, "Write `![words](file)`.");
      }
      return {
        kind: "image",
        src: asset?.src ?? normalizeUri(url.trim()),
        ...(files && file === undefined ? { missing: true } : {}),
        alt: alt ?? "",
        ...(title ? { title } : {}),
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
      } satisfies Image;
    },
    resources: () => [...resources.values()],
  };
}

/** A link inside a link has no meaning, and browsers would end the outer one. */
const withoutLinks = (content: readonly Inline[], calls: Inline[]): readonly Inline[] =>
  content.flatMap((inline): readonly Inline[] => {
    if (inline.kind === "link" && inline.call) {
      calls.push(inline);
      return [];
    }
    if (inline.kind === "link") return withoutLinks(inline.children, calls);
    return ["children" in inline ? { ...inline, children: withoutLinks(inline.children, calls) } : inline];
  });

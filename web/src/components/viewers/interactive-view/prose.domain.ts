// The minimal, safe markdown of a section or callout: headings, bold, italic,
// code and paragraphs, parsed to plain values a View can lay out.

export interface Inline {
  readonly kind: "text" | "strong" | "em" | "code";
  readonly text: string;
}

export interface ProseLine {
  /** 1–6 for a heading, null for a paragraph. */
  readonly heading: number | null;
  readonly inlines: readonly Inline[];
}

function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith("**")) out.push({ kind: "strong", text: tok.slice(2, -2) });
    else if (tok.startsWith("`")) out.push({ kind: "code", text: tok.slice(1, -1) });
    else out.push({ kind: "em", text: tok.slice(1, -1) });
    last = m.index + tok.length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

export function parseProse(md: string): ProseLine[] {
  const out: ProseLine[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length > 0) out.push({ heading: null, inlines: parseInline(para.join(" ")) });
    para = [];
  };
  for (const line of md.split("\n")) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      out.push({ heading: (h[1] ?? "").length, inlines: parseInline(h[2] ?? "") });
    } else if (line.trim() === "") {
      flush();
    } else {
      para.push(line);
    }
  }
  flush();
  return out;
}

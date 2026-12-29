/** The text between the fences, and the document with those lines left blank. */
export interface FrontMatter {
  readonly text: string | null;
  /** As long as the source, so that every line and column stays where it was. */
  readonly body: string;
}

/** A key, something that belongs to one, or a comment. */
const LINE = /^(?:["']?[\p{L}\p{N}_][^:]*:(?:\s|$)|\s+\S|- |-$|#|[\]}]|\s*$)/u;
const KEY = /^["']?[\p{L}\p{N}_][^:]*:(?:\s|$)/u;

/**
 * Takes off front matter: `---` on the first line, keys, and `---` again. A
 * document that only starts with a rule keeps it, because no key follows.
 */
export function splitFrontMatter(source: string): FrontMatter {
  const fenced = /^---[ \t]*\n(.*?)\n---[ \t]*(?=\n|$)/s.exec(source);
  const [whole = "", text = ""] = fenced ?? [];
  const lines = text.split("\n");
  const first = lines.find((line) => !line.startsWith("#")) ?? "";
  if (!KEY.test(first) || !lines.every((line) => LINE.test(line))) return { text: null, body: source };
  return { text, body: whole.replace(/[^\n]/g, " ") + source.slice(whole.length) };
}

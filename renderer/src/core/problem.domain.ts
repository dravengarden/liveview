/** A place in the source: line and column from 1, the column in UTF-16 units. */
export interface Place {
  readonly line: number;
  readonly column: number;
}

/** Stable names of the kinds of problem. The README says what each one means. */
export type ProblemCode =
  | "html-attribute"
  | "image-without-alt"
  | "invalid-formula"
  | "missing-footnote"
  | "unused-footnote"
  | "missing-file"
  | "remote-file"
  | "stray-html"
  | "unknown-language"
  | "unknown-element"
  | "unsafe-html"
  | "unsafe-link"
  | "component-syntax"
  | "unsupported";

/** Something the author should know. A document with an error is not published. */
export interface Problem extends Place {
  readonly level: "error" | "information";
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
}

const INFORMATION: ReadonlySet<ProblemCode> = new Set(["unused-footnote", "unknown-language", "html-attribute", "image-without-alt"]);

export type Report = (code: ProblemCode, place: Place, message: string, hint?: string) => void;

export interface Problems {
  readonly report: Report;
  /** Everything reported so far, in the order of the source. */
  readonly all: () => readonly Problem[];
}

export function createProblems(): Problems {
  const found: Problem[] = [];
  return {
    report: (code, { line, column }, message, hint) => {
      const level = INFORMATION.has(code) ? "information" : "error";
      found.push({ level, code, message, line, column, ...(hint === undefined ? {} : { hint }) });
    },
    all: () => found.toSorted((a, b) => a.line - b.line || a.column - b.column),
  };
}

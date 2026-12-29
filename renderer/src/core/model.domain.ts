// The typed document. The Markdown kinds are closed: a new look is a component,
// never another kind.

/** A run of text, or a unit inside one. */
export type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "break" }
  | { readonly kind: "strong" | "emphasis" | "strike"; readonly children: readonly Inline[] }
  | {
    readonly kind: "link";
    /** Checked and percent-encoded; relative addresses are for the host to resolve. */
    readonly href: string;
    readonly title?: string;
    /** The text is the address itself, so nothing may change in it. */
    readonly bare: boolean;
    readonly children: readonly Inline[];
  };

/** A block, with the line of the source where it starts, from 1. */
export type Block =
  | { readonly kind: "paragraph"; readonly line: number; readonly content: readonly Inline[] }
  | {
    readonly kind: "heading";
    readonly line: number;
    readonly depth: 1 | 2 | 3 | 4 | 5 | 6;
    readonly content: readonly Inline[];
  }
  | {
    readonly kind: "list";
    readonly line: number;
    /** Number of the first item, or null for a list without numbers. */
    readonly start: number | null;
    readonly items: readonly ListItem[];
  }
  | { readonly kind: "quote"; readonly line: number; readonly blocks: readonly Block[] }
  | { readonly kind: "rule"; readonly line: number };

export type TaskState = "open" | "done";

export interface ListItem {
  readonly line: number;
  readonly task: TaskState | null;
  /** The item's own text, in a list without blank lines; otherwise empty. */
  readonly content: readonly Inline[];
  readonly blocks: readonly Block[];
}

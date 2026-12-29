// The contract between a rendered document and whatever points into it:
// narration, search, links to a place, reading positions.

/** Raised when ids, canonical text or the target grammar change. */
export const CONTRACT = 4;

export type BlockKind = "prose" | "code" | "table" | "math" | "image" | "component";

/** A part of a block that something may point to, such as `node:A` with the label "Model". */
export interface Target {
  readonly key: string;
  readonly label: string;
}

/** An inline formula. In the text it is one U+FFFC character. */
export interface Formula {
  /** Its position in the text, in UTF-16 units. */
  readonly at: number;
  readonly tex: string;
}

export interface FootnoteCall {
  readonly number: number;
  /** UTF-16 position of the printed reference in the caller’s canonical text. */
  readonly at: number;
}

export interface BlockRecord {
  /** The hash, or `hash.2` for the second block with the same content. */
  readonly id: string;
  /** See `blockDigest`. */
  readonly hash: string;
  readonly kind: BlockKind;
  /**
   * The element in the page: `h2`, `p`, `li` and so on. A narrator pauses by it.
   * A `table`, `img` or `svg` is inside the element that has the id.
   */
  readonly tag: string;
  /**
   * Canonical text: Unicode as shown, with every run of spaces collapsed to one.
   * Code preserves the complete Markdown body including whitespace.
   * In a table a tab separates cells and a line break rows.
   * A block inside this one, such as a list in a list item, is a record of its
   * own and not part of this text.
   */
  readonly text: string;
  /** A component's shorter draft for the narrator; empty for silence. */
  readonly spoken?: string;
  /** Tables only. Leading rows excluded from row and cell targets, including zero. Outside the digest. */
  readonly headerRows?: number;
  /** Number of the endnote containing this block. */
  readonly footnote?: number;
  readonly footnoteCalls?: readonly FootnoteCall[];
  readonly formulas: readonly Formula[];
  /** The parts a component declares. Lines, rows and cells need no entry. */
  readonly targets: readonly Target[];
  /** Line of the source, from 1. */
  readonly line: number;
}

/** Every block of a document in reading order. */
export interface BlockList {
  readonly contract: typeof CONTRACT;
  /** Language of the document, as a BCP 47 tag. */
  readonly lang: string;
  readonly blocks: readonly BlockRecord[];
}

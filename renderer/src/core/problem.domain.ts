/** Something the author should know. A document with an error is not published. */
export interface Problem {
  readonly level: "error" | "information";
  /** Stable name of the kind of problem, such as `unsafe-link`. */
  readonly code: string;
  readonly message: string;
  /** Line of the source, from 1. */
  readonly line?: number;
  readonly hint?: string;
}

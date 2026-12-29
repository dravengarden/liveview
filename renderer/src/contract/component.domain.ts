// Structural types keep the contract independent of the publishing implementation.
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type RootAttributes = Readonly<Record<string, string | number | boolean | undefined>>;
export type Node = Element | { readonly type: "text"; readonly value: string };
export interface Element {
  readonly type: "element";
  readonly tagName: string;
  readonly properties: RootAttributes;
  readonly children: readonly Node[];
}

export interface Resource {
  readonly path: string;
  readonly hash: string | null;
}

export interface Problem {
  readonly level: "error" | "information";
  readonly code: string;
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly hint?: string;
}

export interface Input { readonly props: Json; readonly lang: string }  // language of the document

export interface ComponentDefinition {
  /** What it contains, from the props alone. */
  describe(input: Input): Description | Promise<Description>;
  /** Slow or derived work while publishing. Skipped if `describe` found an error. */
  prepare?(input: Input): Prepared | Promise<Prepared>;
  view(input: {
    readonly root: RootAttributes;       // spread on the outermost element
    readonly props: Json;
    readonly data: Json | undefined;     // from `prepare`
    readonly labels: Json;               // `labels` in the document's language
    readonly slot: (name: string) => Node;   // goes anywhere in the returned tree
  }): Element;                           // hast; attributes have their HTML names
  readonly labels: Readonly<Record<string, Json>>;  // words the component adds, by language
  /** A collection slot may wrap its child blocks in a semantic list. */
  readonly slotTags?: Readonly<Record<string, "ol" | "ul" | "figcaption">>;
  readonly live: boolean;                // has behaviour in the reader's script
}
export interface Description {
  readonly text: string;                 // everything it says, as plain text
  readonly spoken?: string;              // shorter first draft for the narrator; "" for silence
  readonly targets: readonly Target[];   // parts that narration may point to
  readonly problems: readonly Problem[];
}
export interface Target { readonly key: string; readonly label: string }  // "node:A", "Model"
export interface Prepared {
  readonly data: Json;
  readonly resources: readonly Resource[];
  readonly problems: readonly Problem[]; // `line` counts from the component's first line
}

// The page as a tree. The nodes are those of hast, so other
// tools can take them, with each attribute under the name it has in HTML.

export interface Element {
  readonly type: "element";
  readonly tagName: string;
  readonly properties: Attributes;
  readonly children: readonly Node[];
}

export interface Text {
  readonly type: "text";
  readonly value: string;
}

export type Node = Element | Text;

export interface Root {
  readonly type: "root";
  readonly children: readonly Node[];
}

/** `true` is for attributes that HTML itself has as switches, such as `disabled`. One that is `undefined` or `false` is not there. */
export type Attributes = Readonly<Record<string, string | number | boolean | undefined>>;

/** What may stand among children: a string is text, and a nested list is flattened. */
export type Child = Node | string | readonly Child[];

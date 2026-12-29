// The contract between content, catalog and hosts. Types only: a reader never
// loads the catalog itself, only the Views and the published nodes.

export type Lang = "en" | "zh";

/** The JSON Schema subset the catalog exports and both checkers implement. */
export interface JsonSchema {
  readonly type?: "object" | "array" | "string" | "number" | "integer" | "boolean";
  readonly description?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean | JsonSchema;
  readonly items?: JsonSchema;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly maxLength?: number;
  readonly minLength?: number;
  readonly anyOf?: readonly JsonSchema[];
}

/** What a string prop points at. The checker resolves it; the schema cannot. */
export type RefKind = "dataset" | "column" | "number" | "control" | "diagram-node" | "part";

export type Content = "markdown" | "diagram" | "table" | "diagram-or-code" | "code" | "media";

export interface ChildSpec {
  readonly description: string;
  readonly label?: string;
  readonly props: JsonSchema;
  readonly refs?: Readonly<Record<string, RefKind>>;
  readonly min: number;
  readonly max: number;
}

/** One catalog entry as JSON: everything a checker, an editor or an agent needs. */
export interface CatalogEntry {
  readonly name: string;
  /** Raised only for a change an older View cannot render. */
  readonly version: number;
  readonly description: string;
  readonly whenToUse: string;
  readonly syntax: "directive" | "fence" | "both";
  /** Other names authors may use, with the props each one implies. */
  readonly aliases?: Readonly<Record<string, Props>>;
  /** The prop that takes the text after `:::name`. */
  readonly label?: string;
  readonly props: JsonSchema;
  /** Prop path (`y.*.column`) to what it names. */
  readonly refs?: Readonly<Record<string, RefKind>>;
  readonly content?: { readonly accepts: Content; readonly min: number };
  /** Exactly one of these must be present, e.g. `["data", "content"]`. */
  readonly oneOf?: readonly string[];
  readonly children?: Readonly<Record<string, ChildSpec>>;
  /** Opens a state scope: takes a `state` fence, and its names are visible inside. */
  readonly scope?: boolean;
  /** Only meaningful inside a scope. */
  readonly needsScope?: boolean;
  readonly live: boolean;
  readonly sourceFence?: string;
  readonly child?: boolean;
  readonly examples: readonly { readonly title: string; readonly source: string }[];
}

export type ControlSpec =
  | { readonly kind: "slider"; readonly label: string; readonly min: number; readonly max: number; readonly step?: number; readonly start: number; readonly unit?: string }
  | { readonly kind: "toggle"; readonly label: string; readonly start: boolean }
  | { readonly kind: "choice"; readonly label: string; readonly options: readonly string[]; readonly start: string };

export interface DataSpec {
  readonly rows?: readonly Readonly<Record<string, string | number | boolean>>[];
  readonly range?: { readonly name: string; readonly from: number; readonly to: number; readonly step?: number };
  readonly of?: string;
  readonly where?: string;
  readonly add?: Readonly<Record<string, string>>;
}

export interface StateSpec {
  readonly controls?: Readonly<Record<string, ControlSpec>>;
  readonly data?: Readonly<Record<string, DataSpec>>;
  readonly values?: Readonly<Record<string, string>>;
}

export type Props = Readonly<Record<string, unknown>>;

// A document plus its current signals, resolved to finished values: every
// string interpolated, every table cell formatted, every widget carrying its
// value. Views lay the result out and report actions; they decide nothing.
//
// Each block resolves on its own. A failure in one block becomes a `failed`
// tile and never reaches its siblings.

import { type Plot, resolvePlot } from "./charts.domain.ts";
import { isUnavailable } from "./expr.domain.ts";
import { evalMetric, interpolate } from "./interpolate.domain.ts";
import { type InteractiveState, type Kernel, optionKey } from "./kernel.domain.ts";
import { clampNumber, parseNumberDraft } from "./numeric.domain.ts";
import { parseProse, type ProseLine } from "./prose.domain.ts";
import {
  type Block,
  type CalloutKind,
  type ChartControl,
  type Document,
  type Metric,
  type Opt,
  type Signal,
  SUPPORTED_MAJOR,
  type Widget,
} from "./types.domain.ts";

/** Max table rows rendered inline (a report table is a preview, not a data dump);
 *  a larger dataset is truncated with a note rather than freezing the reader. */
const MAX_TABLE_ROWS = 100;

export interface MetricValue {
  readonly label: string;
  readonly value: string;
}

export interface Choice {
  readonly key: string;
  readonly label: string;
}

interface Bounds<T> {
  readonly min?: T;
  readonly max?: T;
}

interface Control {
  /** Identifies this control within the document. */
  readonly id: string;
  readonly signal: string;
  readonly label: string;
}

interface Choosing extends Control {
  readonly choices: readonly Choice[];
  readonly options: readonly Opt[];
}

/** One widget with its current value. */
export type WidgetValue =
  | (Control & { readonly type: "slider"; readonly value: number; readonly min: number; readonly max: number; readonly step: number })
  | (Control & { readonly type: "rangeSlider"; readonly value: readonly [number, number]; readonly min: number; readonly max: number; readonly step: number })
  | (Control & { readonly type: "numberInput"; readonly text: string; readonly bounds: Bounds<number> & { readonly step?: number } })
  | (Control & { readonly type: "stepper"; readonly value: number; readonly decremented: number; readonly incremented: number })
  | (Control & { readonly type: "toggle"; readonly checked: boolean })
  | (Choosing & { readonly type: "segmented" | "radioGroup" | "select"; readonly chosen: string })
  | (Choosing & { readonly type: "multiSelect" | "checkboxGroup"; readonly chosen: readonly string[]; readonly chosenLabel: string })
  | (Control & { readonly type: "textInput"; readonly text: string; readonly maxLength?: number })
  | (Control & { readonly type: "datePicker"; readonly text: string; readonly bounds: Bounds<string> })
  | (Control & { readonly type: "dateRange"; readonly from: string; readonly to: string; readonly bounds: Bounds<string> })
  | (Control & { readonly type: "button"; readonly resets: readonly string[] });

/** The controls and readouts docked under a plot. */
export interface Dock {
  /** `null` where a control names a signal that declares no widget. */
  readonly controls: readonly (WidgetValue | null)[];
  readonly readouts: readonly MetricValue[];
  /** The signals a Reset returns to `init`; empty while there is nothing to reset. */
  readonly resets: readonly string[];
}

export type ResolvedBlock =
  | { readonly block: "failed"; readonly message: string }
  | { readonly block: "section"; readonly prose: readonly ProseLine[] }
  | { readonly block: "metric"; readonly metric: MetricValue }
  | { readonly block: "metricGroup"; readonly metrics: readonly MetricValue[] }
  | { readonly block: "callout"; readonly kind: CalloutKind; readonly prose: readonly ProseLine[] }
  | { readonly block: "chart"; readonly plot: Plot; readonly dock: Dock }
  | { readonly block: "chartGroup"; readonly title: string; readonly plots: readonly Plot[]; readonly dock: Dock }
  | {
    readonly block: "table";
    readonly columns: readonly string[];
    readonly rows: readonly (readonly string[])[];
    /** How many rows were left out, as a finished sentence; empty for none. */
    readonly more: string;
  }
  | { readonly block: "input"; readonly widget: WidgetValue }
  | { readonly block: "panel"; readonly title: string; readonly children: readonly ResolvedBlock[] }
  | { readonly block: "stack" | "columns"; readonly children: readonly ResolvedBlock[] }
  | { readonly block: "tabs"; readonly tabs: readonly { readonly title: string; readonly children: readonly ResolvedBlock[] }[] };

export type ParsedDocument =
  | { readonly ok: true; readonly doc: Document }
  | { readonly ok: false; readonly message: string };

export function parseInteractiveDocument(content: string | null): ParsedDocument {
  if (content === null || content.trim() === "") {
    return { ok: false, message: "This interactive view is empty." };
  }
  let doc: Document;
  try {
    doc = JSON.parse(content) as Document;
  } catch {
    return { ok: false, message: "This interactive view could not be parsed (invalid JSON)." };
  }
  if (typeof doc !== "object" || doc === null) {
    return { ok: false, message: "This interactive view is malformed." };
  }
  const major = doc.interactiveView;
  if (typeof major !== "number" || major > SUPPORTED_MAJOR) {
    return {
      ok: false,
      message: `This interactive view needs a newer reader (schema v${String(major)}).`,
    };
  }
  return { ok: true, doc };
}

interface Scope {
  readonly kernel: Kernel;
  readonly signals: Record<string, Signal>;
  readonly drafts: InteractiveState["drafts"];
}

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const list = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

const bounds = <T>(w: { min?: T; max?: T }): Bounds<T> => ({
  ...(w.min !== undefined ? { min: w.min } : {}),
  ...(w.max !== undefined ? { max: w.max } : {}),
});

function resolveWidget(widget: Widget, signal: string, id: string, scope: Scope): WidgetValue {
  const current = scope.kernel.get(signal);
  const control = { id, signal, label: widget.label ?? "" };
  switch (widget.type) {
    case "slider":
      return {
        ...control,
        type: "slider",
        value: num(current, widget.min),
        min: widget.min,
        max: widget.max,
        step: widget.step ?? 1,
      };
    case "rangeSlider":
      return {
        ...control,
        type: "rangeSlider",
        value: [num(list(current)[0], widget.min), num(list(current)[1], widget.max)],
        min: widget.min,
        max: widget.max,
        step: widget.step ?? 1,
      };
    case "numberInput": {
      // An intermediate edit (cleared field, a lone `-`, `1e`) stays on screen
      // instead of snapping to 0. The draft shows only while it still denotes
      // the committed value, so an external change (a reset button) replaces it.
      const value = num(current, 0);
      const draft = scope.drafts[id];
      const typed = draft === undefined ? null : parseNumberDraft(draft);
      const showDraft = draft !== undefined &&
        (typed === null || clampNumber(typed, widget.min, widget.max) === value);
      return {
        ...control,
        type: "numberInput",
        text: showDraft ? draft : String(value),
        bounds: { ...bounds(widget), ...(widget.step !== undefined ? { step: widget.step } : {}) },
      };
    }
    case "stepper": {
      const value = Math.round(num(current, 0));
      return {
        ...control,
        type: "stepper",
        value,
        decremented: clampNumber(value - 1, widget.min, widget.max),
        incremented: clampNumber(value + 1, widget.min, widget.max),
      };
    }
    case "toggle":
      return { ...control, type: "toggle", checked: current === true };
    case "segmented":
    case "radioGroup":
    case "select":
      return { ...control, ...choices(widget.options), type: widget.type, chosen: optionKey(current) };
    case "multiSelect":
    case "checkboxGroup": {
      const chosen = list(current).map(optionKey);
      const offered = choices(widget.options);
      return {
        ...control,
        ...offered,
        type: widget.type,
        chosen,
        chosenLabel: chosen
          .map((k) => offered.choices.find((c) => c.key === k)?.label ?? "")
          .filter((s) => s !== "")
          .join(", "),
      };
    }
    case "textInput":
      return {
        ...control,
        type: "textInput",
        text: String(current ?? ""),
        ...(widget.maxLength !== undefined ? { maxLength: widget.maxLength } : {}),
      };
    case "datePicker":
      return { ...control, type: "datePicker", text: String(current ?? ""), bounds: bounds(widget) };
    case "dateRange":
      return {
        ...control,
        type: "dateRange",
        from: String(list(current)[0] ?? ""),
        to: String(list(current)[1] ?? ""),
        bounds: bounds(widget),
      };
    case "button":
      return {
        ...control,
        type: "button",
        label: widget.label ?? "Button",
        resets: widget.action?.reset ?? [],
      };
    default:
      return assertNever(widget);
  }
}

function choices(options: readonly Opt[]): { choices: Choice[]; options: readonly Opt[] } {
  return { choices: options.map((o) => ({ key: optionKey(o.value), label: o.label })), options };
}

/** An `input` block or docked control: a standalone `widget`, or the one
 *  declared on the referenced `signal`. */
function resolveControl(control: ChartControl, id: string, scope: Scope): WidgetValue | null {
  const widget = control.widget ?? (control.signal ? scope.signals[control.signal]?.widget : undefined);
  return widget ? resolveWidget(widget, control.signal ?? "", id, scope) : null;
}

function resolveMetric(metric: Metric, scope: Scope): MetricValue {
  return { label: metric.label, value: evalMetric(metric.value, metric.format, scope.kernel) };
}

function resolveDock(
  block: { controls?: ChartControl[]; readouts?: Metric[] },
  path: string,
  scope: Scope,
): Dock {
  const controls = block.controls ?? [];
  const signals = controls
    .map((c) => c.signal)
    .filter((s): s is string => typeof s === "string" && s.length > 0);
  return {
    controls: controls.map((c, i) => resolveControl(c, `${path}.control${i}`, scope)),
    readouts: (block.readouts ?? []).map((m) => resolveMetric(m, scope)),
    resets: signals.length > 0 && scope.kernel.dirty(signals) ? signals : [],
  };
}

function cellText(v: unknown): string {
  if (v === undefined || v === null || isUnavailable(v)) return "—";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "—";
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
}

/** Columns default to the dataset's declared schema order; unavailable data (a
 *  `source` that is not loaded) resolves to a graceful empty tile. */
function resolveTable(block: Extract<Block, { block: "table" }>, scope: Scope): ResolvedBlock {
  const ds = scope.kernel.data(block.data);
  if (!ds?.rows) return { block: "failed", message: "This table's data is unavailable." };
  const columns = block.columns ?? Object.keys(ds.columns);
  const shown = ds.rows.slice(0, MAX_TABLE_ROWS);
  const left = ds.rows.length - shown.length;
  return {
    block: "table",
    columns,
    rows: shown.map((r) => columns.map((c) => cellText(r[c]))),
    more: left > 0 ? `+ ${left} more row${left === 1 ? "" : "s"}` : "",
  };
}

function resolveBlock(block: Block, path: string, scope: Scope): ResolvedBlock {
  switch (block.block) {
    case "section":
      return { block: "section", prose: parseProse(interpolate(block.md, scope.kernel)) };
    case "metric":
      return { block: "metric", metric: resolveMetric(block, scope) };
    case "metricGroup":
      return { block: "metricGroup", metrics: block.items.map((m) => resolveMetric(m, scope)) };
    case "callout":
      return {
        block: "callout",
        kind: block.kind ?? "note",
        prose: parseProse(interpolate(block.md, scope.kernel)),
      };
    case "chart":
      return {
        block: "chart",
        plot: resolvePlot(path, block, scope.kernel, scope.signals),
        dock: resolveDock(block, path, scope),
      };
    case "chartGroup":
      return {
        block: "chartGroup",
        title: block.title ?? "",
        plots: block.charts.map((c, i) => resolvePlot(`${path}.${i}`, c, scope.kernel, scope.signals)),
        dock: resolveDock(block, path, scope),
      };
    case "table":
      return resolveTable(block, scope);
    case "input": {
      const widget = resolveControl(block, path, scope);
      return widget
        ? { block: "input", widget }
        : { block: "failed", message: "This input has no widget." };
    }
    case "panel":
      return {
        block: "panel",
        title: block.title ?? "",
        children: resolveBlocks(block.children, path, scope),
      };
    case "stack":
    case "columns":
      return { block: block.block, children: resolveBlocks(block.children, path, scope) };
    case "tabs":
      return {
        block: "tabs",
        tabs: block.items.map((t, i) => ({
          title: t.title,
          children: resolveBlocks(t.children, `${path}.${i}`, scope),
        })),
      };
    default:
      return assertNever(block);
  }
}

function resolveBlocks(blocks: readonly Block[], path: string, scope: Scope): ResolvedBlock[] {
  return blocks.map((block, i) => {
    try {
      return resolveBlock(block, `${path}.${i}`, scope);
    } catch {
      return { block: "failed", message: "This block couldn't render." };
    }
  });
}

/** Resolve a document's top-level view for one state of its signals. */
export function resolveDocument(
  doc: Document,
  kernel: Kernel,
  drafts: InteractiveState["drafts"],
): readonly ResolvedBlock[] {
  return resolveBlocks(doc.view ?? [], "view", { kernel, signals: doc.signals ?? {}, drafts });
}

function assertNever(x: never): never {
  throw new Error(`unhandled variant: ${JSON.stringify(x)}`);
}

// `liveview-renderer/expression`: the expression language, `{{…}}` in text, and
// the state behind a document's controls. It needs no React and no browser.
// Entry files are the only ones that re-export.

export {
  type Ast,
  evalDatasetExpr,
  evalDerived,
  type EvalDataset,
  type EvalEnv,
  isoInstant,
  isUnavailable,
  MAX_EXPR_DEPTH,
  parseExpr,
  type Scalar,
  type Unavailable,
  UNAVAILABLE,
} from "./expr.domain.ts";
export { evalMetric, interpolate, renderValue } from "./interpolate.domain.ts";
export {
  applyAction,
  type BaseSignals,
  buildSpec,
  type Computed,
  computeValues,
  initialState,
  type InteractiveAction,
  type InteractiveState,
  type Kernel,
  kernelOf,
  optionKey,
  type Selection,
  type SignalReader,
  type Spec,
} from "./kernel.domain.ts";
export {
  cellNumber,
  clampBins,
  clampNumber,
  MAX_HISTOGRAM_BINS,
  numericExtent,
  parseNumberDraft,
} from "./numeric.domain.ts";
export {
  type ColumnType,
  type SignalType,
  type DataSet,
  type Opt,
  type ButtonAction,
  type Widget,
  type WidgetType,
  type SelectionSource,
  type ChartField,
  type ChartMark,
  type ChartKind,
  type Overlay,
  type Signal,
  type ChartControl,
  type GroupChart,
  type CalloutKind,
  type AudioSpec,
  type Metric,
  type Tab,
  type Block,
  type Document,
  SUPPORTED_MAJOR,
} from "./types.domain.ts";

---
type: living
status: current
description: Closed interactive document grammar, semantic checking, and reactive execution.
---
# Interactive View

### req-1v0001: Shared versioned IR

Interactive View MUST use the version-1 declarative JSON document shape
(`interactiveView`, data, signals, view), recognized as either
`*.interactive-view.json` or an interactive-view Markdown fence. The Rust
serde IR defines the closed tagged block, widget, signal and chart catalogs;
the client consumes the corresponding shape. The checker rejects unknown
major versions and structurally malformed documents. See
[ADR 0003](../decisions/adr-0003-closed-interactive-view-grammar.md).

- Verified-by: `test:src/check/interactive_view.rs::minimal_valid_doc_passes`

### req-1v0002: Chart marks and channels

The version-1 chart catalog MUST be limited to line, area, bar,
barHorizontal, pie, scatter, histogram, candlestick, volume and depth.
The checker validates dataset and column references and channel types
against the chosen mark (including numeric OHLC values), and bounds
histogram bins. The renderer uses corresponding React components,
including Recharts, rather than arbitrary visualization programs.

- Verified-by: `test:src/check/interactive_view.rs::line_chart_valid_passes`
- Verified-by: `test:src/check/interactive_view.rs::chart_unknown_column_rejected`
- Verified-by: `test:src/check/interactive_view.rs::chart_channel_type_mismatch_rejected`
- Verified-by: `test:src/check/interactive_view.rs::candlestick_non_numeric_ohlc_rejected`
- Verified-by: `test:src/check/interactive_view.rs::histogram_bins_are_bounded`

### req-1v0003: Signal sources and initialization

Signals MUST have distinct names from datasets and exactly one source:
widget, chart selection, or derived expression. The checker validates
declared type, initialization, widget bounds/options, and chart-selection
mark and column compatibility.

- Verified-by: `test:src/check/interactive_view.rs::name_collision_rejected`
- Verified-by: `test:src/check/interactive_view.rs::widget_type_mismatch`
- Verified-by: `test:src/check/interactive_view.rs::init_must_match_signal_type`
- Verified-by: `test:src/check/interactive_view.rs::init_must_fit_widget`
- Verified-by: `test:src/check/interactive_view.rs::chart_selection_type_mismatch_rejected`
- Verified-by: `test:src/check/interactive_view.rs::chart_selection_unsupported_mark_rejected`

### req-1v0004: Typed derived datasets and unified DAG

Dataset definitions MUST have exactly one data origin; inline values have
a declared column schema and a 32 KiB serialized byte budget. Derived
datasets must yield a dataset, with inferred output columns. The expression
checker resolves references and types, and prohibits cycles across derived
signals and datasets, not merely cycles within one kind of node.

- Verified-by: `test:src/check/interactive_view.rs::derived_dataset_cross_filter_passes`
- Verified-by: `test:src/check/interactive_view.rs::derived_dataset_bad_column_rejected`
- Verified-by: `test:src/check/interactive_view.rs::derived_dataset_not_a_dataset_rejected`
- Verified-by: `test:src/check/interactive_view.rs::derived_type_mismatch`
- Verified-by: `test:src/check/interactive_view.rs::mixed_signal_dataset_cycle_rejected`
- Verified-by: `test:src/check/interactive_view.rs::dataset_dataset_cycle_rejected`

### req-1v0005: Reactive execution

The reader MUST keep base signals in React state, derive datasets and
signals from the committed snapshot using bounded fixpoint evaluation,
and pass the updated kernel to dependent widgets and charts. Reset restores
initial base values. Derived filters enable cross-filtering; unavailable
values propagate without presenting nonfinite numbers as valid data.
See `web/src/components/viewers/interactive-view/kernel.ts`.

- Verified-by: `test:web/src/components/viewers/interactive-view/expr.test.ts::with stores absent cells as null, never the UNAVAILABLE symbol`
- Verified-by: `test:web/src/components/viewers/interactive-view/expr.test.ts::with does not mutate the input rows`

### req-1v0006: Layout and binding validation

The checker MUST enforce bounded nesting, collapsible columns,
segmented-control option limits and valid references in chart controls,
readouts, interpolations and reactive overlays. Overlay accessors and types
must match the renderer grammar and chart axis; unsupported mark/overlay
combinations are rejected.

- Verified-by: `test:src/check/interactive_view.rs::columns_must_collapse`
- Verified-by: `test:src/check/interactive_view.rs::segmented_option_cap`
- Verified-by: `test:src/check/interactive_view.rs::chart_docked_control_unknown_signal_rejected`
- Verified-by: `test:src/check/interactive_view.rs::chart_docked_readout_unknown_signal_rejected`
- Verified-by: `test:src/check/interactive_view.rs::overlay_accessor_must_match_renderer_grammar`
- Verified-by: `test:src/check/interactive_view.rs::interpolation_grammar_matches_renderer`
- Verified-by: `test:src/check/interactive_view.rs::overlay_on_pie_rejected`

## Known Implementation Deviations

- **S03 — External dataset delivery is incomplete.** The checker accepts
  source-backed datasets with declared columns and a root-relative content
  path without dot or dot-dot segments (`src/check/interactive_view.rs`,
  check_data_source). It does not load or validate external rows.
  The client kernel's buildSpec initializes source-backed datasets with
  null rows and has no fetch transition to loaded data; dependents remain
  unavailable. Checker acceptance therefore does not establish that an
  external dataset is renderable.

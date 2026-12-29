// The chart renderer — one recharts chart per resolved `Plot`, via an exhaustive
// `switch` (with a `never` default) so a new mark is a compile error. Lazy-loaded
// (recharts is heavy) so only chapters with a chart pull the chunk.
//
// Soundness/resilience contract (mirrors widgets/blocks):
//   • Colours come from the MUI THEME palette — no author colour/CSS field — so
//     every chart is legible in light AND dark, no visual review needed.
//   • The container is responsive (width 100%, fixed height); axes/grid/tooltip
//     are themed so nothing is invisible in dark mode; layout adapts to phone
//     width automatically.
//   • Unavailable/empty data renders a small "no data" tile, never a crash (the
//     block boundary in blocks.view.tsx is the outer net; this is the inner one).

import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Box, Typography, useTheme } from "@mui/material";
import type { Theme } from "@mui/material";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import type { AxisDomain, Candle, Plot, PlotOverlay, Series } from "./charts.domain.ts";
import type { InteractiveAction } from "liveview-renderer/expression";
import type { Dock, MetricValue } from "./resolve.domain.ts";
import { WidgetView } from "./widgets.view.tsx";

/** What a plot needs besides its data. */
export interface ChartEnvironment {
  readonly Control?: typeof WidgetView;
  readonly onAction: (action: InteractiveAction) => void;
  /** Remounts a plot when its box settles at a new width, by plot id. */
  readonly plotVersions: Readonly<Record<string, number>>;
  /** Remounts every plot after the page returns from the background. */
  readonly resumes: number;
  /** The primary pointer is a finger. */
  readonly coarsePointer: boolean;
}

type DrawnPlot = Exclude<Plot, { kind: "empty" }>;

const CHART_HEIGHT = 300;

// recharts' default hover tooltip is unusable on touch: it activates on
// touchMove (so merely SCROLLING past a chart spawns it), never clears on
// touchEnd, and mis-positions on a single touch render — leaving a card stuck
// mid-screen that reads as a frozen image. Two coupled props fix it on a coarse
// pointer, both source-verified against recharts 3.9:
//   • trigger:"click" — the tooltip then reads itemInteraction.click, set ONLY
//     by a real tap/click, never by touchMove (combineTooltipInteractionState).
//     So a scroll no longer spawns it; only a deliberate tap does.
//   • position — a numeric position short-circuits ALL of recharts' cursor +
//     size-measurement + viewport-clamp math (translate.js returns position[key]
//     verbatim), so the tapped readout always lands cleanly top-left in-plot.
// Mouse pointers keep the empty object → default hover-follow. No author knob.
const TOUCH_TOOLTIP = { position: { x: 8, y: 8 }, trigger: "click" } as const;

/** The categorical series palette, drawn from the theme so it tracks light/dark
 *  and any theme change — authors never pick a colour. */
function palette(theme: Theme): string[] {
  const p = theme.palette;
  return [
    p.primary.main,
    p.secondary.main,
    p.success.main,
    p.warning.main,
    p.info.main,
    p.error.main,
    p.primary.light,
    p.secondary.light,
  ];
}

/** A guaranteed colour for series index `i` (the palette is non-empty; the
 *  fallback satisfies the type checker and never actually triggers). */
function colorAt(colors: string[], i: number): string {
  return colors[i % colors.length] ?? "#888888";
}

// recharts' ResponsiveContainer sizes itself from a ResizeObserver on its
// parent. When the chart first lays out while its box has NO usable size — an iOS
// PWA resumed from the background, a bfcache page restore, a lazy chunk mounted
// while its column was still 0-wide — recharts caches that bad measurement and
// draws a collapsed sliver (or, from a stale width, a wrongly-sized static SVG):
// the "it turned into an image" bug. Round 2 remounted on `visibilitychange`,
// but on iOS that event is unreliable on resume (it may not fire, or fires
// before layout settles), so the collapse survived. The robust fix is to observe
// the chart box's OWN geometry: a ResizeObserver fires exactly when the real
// width becomes valid or changes, and we remount the inner ResponsiveContainer
// then (`plotVersions` changes its `key`) so it always re-measures against the
// settled column. `resumes` is a belt-and-suspenders trigger: it changes one
// frame after the page becomes visible again. The `>1px` guard makes the
// observer idempotent — once the width is stable a remount doesn't change it,
// so there is no churn.
function ChartFrame({
  plot,
  selectable = false,
  env,
  children,
}: {
  plot: DrawnPlot;
  selectable?: boolean;
  env: ChartEnvironment;
  children: ReactNode;
}): ReactNode {
  // Each frame heals its OWN plot: it watches its sizing box and remounts the
  // ResponsiveContainer whenever the real geometry settles — so a chart is never
  // stuck at a stale/zero measurement, no matter how it was first mounted.
  const boxRef = useRef<HTMLDivElement | null>(null);
  const { onAction } = env;
  const { id, title } = plot;
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastWidth = 0;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0 && Math.abs(w - lastWidth) > 1) {
        lastWidth = w;
        onAction({ type: "plotResized", plot: id });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [onAction, id]);
  return (
    <Box sx={{ my: 1 }}>
      {title
        ? (
          <Typography
            variant="subtitle2"
            sx={{ mb: 1, color: "text.secondary" }}
          >
            {title}
          </Typography>
        )
        : null}
      <Box
        ref={boxRef}
        sx={{
          width: "100%",
          height: CHART_HEIGHT,
          cursor: selectable ? "pointer" : "default",
        }}
      >
        <Box key={`${env.plotVersions[id] ?? 0}.${env.resumes}`} sx={{ width: "100%", height: "100%" }}>
          {children}
        </Box>
      </Box>
    </Box>
  );
}

// ── chart panel: controls + plot + readouts as ONE card ───────────────────────

/** One docked readout — a compact KPI chip (label over value), a denser take on
 *  the `metric` tile so several fit inline under a plot. */
function ReadoutChip(
  { metric }: { metric: MetricValue },
): ReactNode {
  return (
    <Box sx={{ minWidth: "5.5rem", flex: "0 1 auto" }}>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block", lineHeight: 1.3 }}
      >
        {metric.label}
      </Typography>
      <Typography
        variant="subtitle2"
        sx={{ fontWeight: 700, lineHeight: 1.3, wordBreak: "break-word" }}
      >
        {metric.value}
      </Typography>
    </Box>
  );
}

// A SMART, self-optimising layout — the author lists `controls`/`readouts` and
// never thinks about placement, columns, or breakpoints; the container decides.
// Sound by construction (no visual review), and correct on every screen:
//   • Controls sit BELOW the plot (the preferred reading order — you look at the
//     chart, then reach the tunables under it; on a phone they land under your
//     thumb while the chart stays in view). Readouts sit below the controls.
//   • Placement is CONTAINER-RELATIVE, not viewport-relative. The panel lives in
//     the reader's content column (~358px iPhone / ~788px iPad / ~900px desktop),
//     which is NOT the viewport, so MUI `xs/md` breakpoints would mislay it. We
//     use a CSS Grid `auto-fit` track — `repeat(auto-fit, minmax(min(100%,B),1fr))`
//     — which packs as many equal columns of ≥ B as the real column width fits
//     and stretches them to fill, then wraps. One knob (the min basis) yields
//     1 column on a phone, 2–3 on a tablet, 3+ on desktop, for ANY number of
//     controls/readouts, with zero media queries. `min(100%,B)` guarantees a
//     single control never overflows a narrow column.
const CONTROL_MIN = "240px"; // a slider/segmented stays usable at this width
const READOUT_MIN = "140px"; // a KPI chip is compact; more fit per row

function autoGrid(min: string): object {
  return {
    display: "grid",
    gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${min}), 1fr))`,
    alignItems: "end",
  };
}

/** The docked-controls grid, rendered below the plot(s) — null when empty. A
 *  Reset affordance appears in the strip's top-right ONLY when at least one
 *  control has moved off its `init` (nothing to reset ⇒ no button, so it never
 *  adds noise). Resetting snaps every signal the card's controls drive back to
 *  its declared `init`; derived signals/datasets recompute, so one tap returns
 *  the whole interactive to its starting state. */
function ControlsGrid({ dock, env }: {
  dock: Dock;
  env: ChartEnvironment;
}): ReactNode {
  if (dock.controls.length === 0) return null;
  const { onAction, Control = WidgetView } = env;
  return (
    <Box sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: "divider" }}>
      {dock.resets.length > 0
        ? (
          <Box sx={{ display: "flex", justifyContent: "flex-end", mb: 0.5 }}>
            <Box
              component="button"
              type="button"
              onClick={() => onAction({ type: "reset", signals: dock.resets })}
              sx={{
                display: "inline-flex",
                alignItems: "center",
                gap: 0.5,
                px: 1,
                py: 0.25,
                border: 0,
                borderRadius: 1,
                cursor: "pointer",
                bgcolor: "transparent",
                color: "text.secondary",
                font: "inherit",
                fontSize: 12,
                "&:hover": { bgcolor: "action.hover", color: "text.primary" },
              }}
            >
              <span aria-hidden>↺</span>
              Reset
            </Box>
          </Box>
        )
        : null}
      <Box sx={{ ...autoGrid(CONTROL_MIN), columnGap: 2, rowGap: 1 }}>
        {dock.controls.map((widget, i) => (
          <Box key={i} sx={{ minWidth: 0 }}>
            {widget ? <Control widget={widget} onAction={onAction} /> : null}
          </Box>
        ))}
      </Box>
    </Box>
  );
}

/** The docked-readouts chip grid, below the controls — null when empty. */
function ReadoutsGrid({ readouts }: { readouts: readonly MetricValue[] }): ReactNode {
  if (readouts.length === 0) return null;
  return (
    <Box
      sx={{
        ...autoGrid(READOUT_MIN),
        columnGap: 2.5,
        rowGap: 1,
        px: 2,
        py: 1.25,
        borderTop: 1,
        borderColor: "divider",
        bgcolor: "action.hover",
      }}
    >
      {readouts.map((m, i) => <ReadoutChip key={i} metric={m} />)}
    </Box>
  );
}

/** Wrap ONE chart in a unified card WHEN it declares docked `controls`/`readouts`
 *  — the plot on top, a self-arranging controls grid below it, then a readout
 *  chip grid — so the tunable and its visual effect read as one unit. A chart
 *  with neither renders frameless, exactly as before (no corpus-wide restyle). */
function ChartCard({ dock, env, children }: {
  dock: Dock;
  env: ChartEnvironment;
  children: ReactNode;
}): ReactNode {
  if (dock.controls.length === 0 && dock.readouts.length === 0) return children;
  return (
    <Box
      sx={{
        my: 1,
        border: 1,
        borderColor: "divider",
        borderRadius: 2,
        bgcolor: "background.paper",
        overflow: "hidden",
      }}
    >
      <Box sx={{ px: 1, pt: 1 }}>{children}</Box>
      <ControlsGrid dock={dock} env={env} />
      <ReadoutsGrid readouts={dock.readouts} />
    </Box>
  );
}

function ChartEmpty({ message }: { message: string }): ReactNode {
  return (
    <Box
      sx={{
        my: 1,
        p: 3,
        minHeight: "8rem",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 1,
        border: 1,
        borderStyle: "dashed",
        borderColor: "divider",
        bgcolor: "background.paper",
      }}
    >
      <Typography variant="body2" color="text.secondary">
        {message}
      </Typography>
    </Box>
  );
}

// ── themed axis/tooltip props (dark-mode legible) ─────────────────────────────

function axisStroke(theme: Theme): string {
  return theme.palette.text.secondary;
}
function tooltipProps(theme: Theme): {
  contentStyle: CSSProperties;
  labelStyle: CSSProperties;
  itemStyle: CSSProperties;
} {
  return {
    contentStyle: {
      background: theme.palette.background.paper,
      border: `1px solid ${theme.palette.divider}`,
      borderRadius: 8,
      color: theme.palette.text.primary,
      fontSize: 12,
    },
    labelStyle: { color: theme.palette.text.secondary },
    itemStyle: { color: theme.palette.text.primary },
  };
}

const AXIS_TICK = { fontSize: 12 } as const;
const LEGEND_STYLE = { fontSize: 12 } as const;

/** recharts takes a mutable domain tuple. */
function domainOf(domain: AxisDomain): [number, number] | ["auto", "auto"] {
  return domain[0] === "auto" ? ["auto", "auto"] : [domain[0], domain[1] as number];
}

// ── reactive overlays ─────────────────────────────────────────────────────────

/** Reference lines/bands as recharts children, coloured from the theme. */
function overlayElements(overlays: readonly PlotOverlay[], theme: Theme): ReactNode[] {
  return overlays.map((ov) => {
    // extendDomain: a signal-driven line/band set beyond the current data range
    // rescales the axis to stay visible (the point of a reactive threshold/alert).
    const shared = {
      ifOverflow: "extendDomain",
      // Only include `label` when the overlay names one (exactOptionalPropertyTypes
      // forbids passing `undefined` to recharts' label prop).
      ...(ov.label
        ? {
          label: {
            value: ov.label,
            position: "insideTopRight" as const,
            fill: theme.palette.text.secondary,
            fontSize: 11,
          },
        }
        : {}),
    } as const;
    if (ov.shape === "line") {
      return (
        <ReferenceLine
          key={ov.id}
          {...(ov.axis === "x" ? { x: ov.at } : { y: ov.at })}
          stroke={theme.palette.warning.main}
          strokeDasharray="4 3"
          {...shared}
        />
      );
    }
    return (
      <ReferenceArea
        key={ov.id}
        {...(ov.axis === "x" ? { x1: ov.from, x2: ov.to } : { y1: ov.from, y2: ov.to })}
        fill={theme.palette.primary.main}
        fillOpacity={0.12}
        {...shared}
      />
    );
  });
}

// ── candlestick custom shape ──────────────────────────────────────────────────

interface CandleShapeProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  payload?: { _candle?: Candle };
}

/** A recharts `Bar` custom shape drawing an OHLC candle. The bar's value is the
 *  `[low, high]` range, so recharts hands us `y` = pixel(high) and `height` =
 *  the pixel span down to `low`; we linearly interpolate the open/close pixels
 *  inside that span (a linear y-axis) and colour up/down from the theme. */
function makeCandle(up: string, down: string) {
  return function CandleShape(props: CandleShapeProps): ReactNode {
    const { x, y, width, height } = props;
    const candle = props.payload?._candle;
    if (x == null || y == null || width == null || height == null || !candle) return null;
    const { high, low, open, close } = candle;
    if (![high, low, open, close].every((n) => Number.isFinite(n))) return null;
    const span = high - low;
    const pix = (
      v: number,
    ): number => (span === 0 ? y : y + ((high - v) / span) * height);
    const cx = x + width / 2;
    const color = close >= open ? up : down;
    const openY = pix(open);
    const closeY = pix(close);
    const bodyTop = Math.min(openY, closeY);
    const bodyH = Math.max(1, Math.abs(closeY - openY));
    const bodyW = Math.max(1, width * 0.6);
    return (
      <g opacity={candle.opacity}>
        <line
          x1={cx}
          x2={cx}
          y1={y}
          y2={y + height}
          stroke={color}
          strokeWidth={1}
        />
        <rect
          x={cx - bodyW / 2}
          y={bodyTop}
          width={bodyW}
          height={bodyH}
          fill={color}
          stroke={color}
        />
      </g>
    );
  };
}

// ── the plot dispatch (exhaustive) ────────────────────────────────────────────

/** One chart's plot — a standalone `chart` block and a member of a `chartGroup`
 *  share the exact same rendering. The card framing (docked controls/readouts)
 *  is the caller's job — this returns just the plot. */
function ChartPlot({ plot, env }: { plot: Plot; env: ChartEnvironment }): ReactNode {
  return plot.kind === "empty"
    ? <ChartEmpty message={plot.message} />
    : <DrawnChart plot={plot} env={env} />;
}

function DrawnChart({ plot, env }: { plot: DrawnPlot; env: ChartEnvironment }): ReactNode {
  const theme = useTheme();
  // Legend-click isolation: clicking a series in the legend focuses it (others
  // dim); click again to restore. Pure local UI state — no signal, no author
  // syntax, so it stays sound. The clicked series is keyed by its dataKey.
  const [focusedSeries, setFocusedSeries] = useState<string | null>(null);
  // A manual legend click wins over the `highlight` control's emphasis.
  const seriesOpacity = (s: Series): number =>
    focusedSeries === null
      ? s.opacity
      : focusedSeries === s.column || focusedSeries === s.label
      ? 1
      : 0.16;
  const emphasised = focusedSeries !== null || plot.highlighted;
  const legendSeries: readonly Series[] = plot.kind === "candlestick"
    ? plot.averages
    : plot.kind === "scatter"
    ? plot.groups.map((g) => ({ column: g.name, label: g.name, opacity: g.opacity }))
    : "series" in plot
    ? plot.series
    : [];

  // Custom legend content so the SELECTED state is visible ON the legend itself,
  // not only on the plotted line. recharts' default legend gives a click target
  // but no feedback — a reader can't tell which series is isolated/highlighted.
  // Each entry mirrors its series' emphasis: the same `seriesOpacity` dims a
  // ghosted series' swatch+label, and the emphasised one goes bold. Clicking an
  // entry toggles legend isolation so tap-to-focus is
  // discoverable. Colours come from the payload recharts hands us.
  const renderLegend = (props: {
    payload?: readonly {
      value?: unknown;
      color?: string;
      dataKey?: unknown;
      type?: string;
    }[];
  }): ReactNode => {
    // recharts passes EVERY series to a custom `content`, including ones marked
    // `legendType="none"` (which the default legend hides) — e.g. the
    // candlestick's synthetic `_hl` [low,high] bar. Drop those so only real,
    // legend-worthy series show.
    const items = (props.payload ?? []).filter((it) => it.type !== "none");
    return (
      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          alignItems: "center",
          columnGap: 1.5,
          rowGap: 0.5,
          pt: 0.5,
          fontSize: 12,
        }}
      >
        {items.map((it, i) => {
          const label = String(it.value ?? "");
          const key = typeof it.dataKey === "string" ? it.dataKey : label;
          const series = legendSeries.find((s) => s.column === key);
          const op = series ? seriesOpacity(series) : 1;
          const bold = emphasised && op === 1;
          return (
            <Box
              key={i}
              component="span"
              onClick={() => setFocusedSeries((cur) => (cur === key ? null : key))}
              sx={{
                display: "inline-flex",
                alignItems: "center",
                gap: 0.5,
                cursor: "pointer",
                opacity: op,
                fontWeight: bold ? 700 : 400,
                userSelect: "none",
              }}
            >
              <Box
                component="span"
                sx={{
                  width: 10,
                  height: 10,
                  borderRadius: "2px",
                  bgcolor: it.color ?? "text.secondary",
                  flex: "0 0 auto",
                }}
              />
              <Box component="span" sx={{ color: "text.primary" }}>{label}</Box>
            </Box>
          );
        })}
      </Box>
    );
  };

  const { selection } = plot;
  // Emit the bound column from a clicked datum. recharts' Bar/Cell click hands
  // the datum directly (its `payload` is the row) — reliable even for a
  // synthetic click, unlike the chart-level `activeIndex` (only set on hover).
  const pick = (row: Record<string, unknown> | undefined): void => {
    if (selection && row) env.onAction({ type: "pickDatum", selection, row });
  };
  const barClick = selection
    ? { onClick: (d: { payload?: Record<string, unknown> }) => pick(d.payload) }
    : {};
  const colors = palette(theme);
  const stroke = axisStroke(theme);
  const tip = { ...tooltipProps(theme), ...(env.coarsePointer ? TOUCH_TOOLTIP : {}) };

  switch (plot.kind) {
    case "line":
      return (
        <ChartFrame plot={plot} env={env}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={plot.rows}
              margin={{ top: 8, right: 16, bottom: 4, left: 4 }}
            >
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey={plot.xColumn}
                type={plot.xType}
                stroke={stroke}
                tick={AXIS_TICK}
              />
              <YAxis
                stroke={stroke}
                tick={AXIS_TICK}
                width={44}
                domain={domainOf(plot.yDomain)}
              />
              <Tooltip {...tip} />
              {plot.series.length > 1
                ? (
                  <Legend
                    wrapperStyle={LEGEND_STYLE}
                    content={renderLegend}
                  />
                )
                : null}
              {plot.series.map((s, i) => (
                <Line
                  key={s.column}
                  type={plot.curved ? "monotone" : "linear"}
                  dataKey={s.column}
                  name={s.label}
                  stroke={colorAt(colors, i)}
                  strokeWidth={2}
                  strokeOpacity={seriesOpacity(s)}
                  dot={false}
                  activeDot={{ r: 5, strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              ))}
              {overlayElements(plot.overlays, theme)}
            </LineChart>
          </ResponsiveContainer>
        </ChartFrame>
      );

    case "area":
      return (
        <ChartFrame plot={plot} env={env}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={plot.rows}
              margin={{ top: 8, right: 16, bottom: 4, left: 4 }}
            >
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey={plot.xColumn}
                type={plot.xType}
                stroke={stroke}
                tick={AXIS_TICK}
              />
              <YAxis stroke={stroke} tick={AXIS_TICK} width={44} />
              <Tooltip {...tip} />
              {plot.series.length > 1
                ? (
                  <Legend
                    wrapperStyle={LEGEND_STYLE}
                    content={renderLegend}
                  />
                )
                : null}
              {plot.series.map((s, i) => {
                const c = colorAt(colors, i);
                const op = seriesOpacity(s);
                return (
                  <Area
                    key={s.column}
                    type="monotone"
                    dataKey={s.column}
                    name={s.label}
                    {...(plot.stacked ? { stackId: "stack" } : {})}
                    stroke={c}
                    fill={c}
                    fillOpacity={0.25 * op}
                    strokeOpacity={op}
                    strokeWidth={2}
                    activeDot={{ r: 5, strokeWidth: 2 }}
                    isAnimationActive={false}
                  />
                );
              })}
              {overlayElements(plot.overlays, theme)}
            </AreaChart>
          </ResponsiveContainer>
        </ChartFrame>
      );

    case "bar": {
      // Per-datum Cells (for category dimming) exist only while EITHER a click
      // selection or a spotlight is in play.
      const dims = plot.categoryOpacity;
      return (
        <ChartFrame plot={plot} env={env} selectable={selection !== null}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={plot.rows}
              margin={{ top: 8, right: 16, bottom: 4, left: 4 }}
            >
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis dataKey={plot.xColumn} stroke={stroke} tick={AXIS_TICK} />
              <YAxis stroke={stroke} tick={AXIS_TICK} width={44} />
              <Tooltip
                {...tip}
                cursor={{ fill: theme.palette.action.hover }}
              />
              {plot.series.length > 1
                ? (
                  <Legend
                    wrapperStyle={LEGEND_STYLE}
                    content={renderLegend}
                  />
                )
                : null}
              {plot.series.map((s, i) => (
                <Bar
                  key={s.column}
                  dataKey={s.column}
                  name={s.label}
                  {...(plot.stacked ? { stackId: "stack" } : {})}
                  fill={colorAt(colors, i)}
                  fillOpacity={seriesOpacity(s)}
                  isAnimationActive={false}
                  {...barClick}
                >
                  {dims?.map((dim, ri) => <Cell key={ri} fillOpacity={seriesOpacity(s) * dim} />)}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        </ChartFrame>
      );
    }

    case "barHorizontal": {
      return (
        <ChartFrame plot={plot} env={env} selectable={selection !== null}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={plot.rows}
              layout="vertical"
              margin={{ top: 8, right: 16, bottom: 4, left: 8 }}
            >
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis type="number" stroke={stroke} tick={AXIS_TICK} />
              <YAxis
                type="category"
                dataKey={plot.categoryColumn}
                stroke={stroke}
                tick={AXIS_TICK}
                width={96}
              />
              <Tooltip
                {...tip}
                cursor={{ fill: theme.palette.action.hover }}
              />
              <Bar
                dataKey={plot.value.column}
                name={plot.value.label}
                fill={colorAt(colors, 0)}
                isAnimationActive={false}
                {...barClick}
              >
                {plot.categoryOpacity.map((dim, i) => (
                  <Cell key={i} fill={colorAt(colors, i)} fillOpacity={dim} />
                ))}
              </Bar>
              {overlayElements(plot.overlays, theme)}
            </BarChart>
          </ResponsiveContainer>
        </ChartFrame>
      );
    }

    case "pie": {
      return (
        <ChartFrame plot={plot} env={env} selectable={selection !== null}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={plot.slices}
                dataKey="value"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={plot.donut ? "55%" : 0}
                outerRadius="80%"
                stroke={theme.palette.background.paper}
                isAnimationActive={false}
                onClick={(d: {
                  payload?: { row?: Record<string, unknown> };
                  row?: Record<string, unknown>;
                }) => pick(d.payload?.row ?? d.row)}
                label={(e: { name?: string }) => e.name ?? ""}
              >
                {plot.categoryOpacity.map((dim, i) => (
                  <Cell key={i} fill={colorAt(colors, i)} fillOpacity={dim} />
                ))}
              </Pie>
              <Tooltip {...tip} />
              <Legend wrapperStyle={LEGEND_STYLE} />
            </PieChart>
          </ResponsiveContainer>
        </ChartFrame>
      );
    }

    case "scatter": {
      const { size, groups, x, y } = plot;
      return (
        <ChartFrame plot={plot} env={env}>
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 8, right: 16, bottom: 8, left: 4 }}>
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis
                type="number"
                dataKey={x.column}
                name={x.label}
                stroke={stroke}
                tick={AXIS_TICK}
                domain={domainOf(x.domain)}
              />
              <YAxis
                type="number"
                dataKey={y.column}
                name={y.label}
                stroke={stroke}
                tick={AXIS_TICK}
                width={44}
                domain={domainOf(y.domain)}
              />
              {size
                ? (
                  <ZAxis
                    type="number"
                    dataKey={size.column}
                    range={[40, 400]}
                    name={size.label}
                  />
                )
                : null}
              <Tooltip
                {...tip}
                cursor={{ strokeDasharray: "3 3" }}
              />
              {groups.length > 1
                ? (
                  <Legend
                    wrapperStyle={LEGEND_STYLE}
                    content={renderLegend}
                  />
                )
                : null}
              {groups.map((g, i) => (
                <Scatter
                  key={g.name}
                  name={g.name}
                  data={g.rows}
                  fill={colorAt(colors, i)}
                  fillOpacity={seriesOpacity({ column: g.name, label: g.name, opacity: g.opacity })}
                  isAnimationActive={false}
                />
              ))}
              {overlayElements(plot.overlays, theme)}
            </ScatterChart>
          </ResponsiveContainer>
        </ChartFrame>
      );
    }

    case "histogram": {
      return (
        <ChartFrame plot={plot} env={env}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={plot.buckets}
              margin={{ top: 8, right: 16, bottom: 4, left: 4 }}
            >
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="bin"
                stroke={stroke}
                tick={{ fontSize: 10 }}
                interval="preserveStartEnd"
              />
              <YAxis
                stroke={stroke}
                tick={AXIS_TICK}
                width={44}
                allowDecimals={false}
              />
              <Tooltip
                {...tip}
                cursor={{ fill: theme.palette.action.hover }}
              />
              <Bar
                dataKey="count"
                name={plot.label}
                fill={colorAt(colors, 0)}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartFrame>
      );
    }

    case "candlestick": {
      const CandleShape = makeCandle(theme.palette.success.main, theme.palette.error.main);
      const mas = plot.averages;
      return (
        <ChartFrame plot={plot} env={env}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={plot.rows}
              margin={{ top: 8, right: 16, bottom: 4, left: 4 }}
            >
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey={plot.xColumn}
                type={plot.xType}
                stroke={stroke}
                tick={AXIS_TICK}
              />
              <YAxis
                stroke={stroke}
                tick={AXIS_TICK}
                width={48}
                domain={[...plot.yDomain]}
                allowDataOverflow
              />
              <Tooltip {...tip} />
              {mas.length > 0
                ? (
                  <Legend
                    wrapperStyle={LEGEND_STYLE}
                    content={renderLegend}
                  />
                )
                : null}
              <Bar
                dataKey="_hl"
                shape={CandleShape}
                legendType="none"
                isAnimationActive={false}
              />
              {mas.map((m, i) => (
                <Line
                  key={m.column}
                  type="monotone"
                  dataKey={m.column}
                  name={m.label}
                  stroke={colorAt(colors, i)}
                  strokeWidth={1.5}
                  strokeOpacity={seriesOpacity(m)}
                  dot={false}
                  isAnimationActive={false}
                />
              ))}
              {overlayElements(plot.overlays, theme)}
            </ComposedChart>
          </ResponsiveContainer>
        </ChartFrame>
      );
    }

    case "volume": {
      const { rising } = plot;
      const up = theme.palette.success.main;
      const down = theme.palette.error.main;
      return (
        <ChartFrame plot={plot} env={env}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={plot.rows}
              margin={{ top: 8, right: 16, bottom: 4, left: 4 }}
            >
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey={plot.xColumn}
                type={plot.xType}
                stroke={stroke}
                tick={AXIS_TICK}
              />
              <YAxis stroke={stroke} tick={AXIS_TICK} width={44} />
              <Tooltip
                {...tip}
                cursor={{ fill: theme.palette.action.hover }}
              />
              <Bar
                dataKey={plot.value.column}
                name={plot.value.label}
                isAnimationActive={false}
              >
                {plot.rows.map((_r, i) => (
                  <Cell key={i} fill={rising ? (rising[i] ? up : down) : colorAt(colors, 0)} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartFrame>
      );
    }

    case "depth": {
      const up = theme.palette.success.main;
      const down = theme.palette.error.main;
      return (
        <ChartFrame plot={plot} env={env}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={plot.rows}
              margin={{ top: 8, right: 16, bottom: 4, left: 4 }}
            >
              <CartesianGrid
                stroke={theme.palette.divider}
                strokeDasharray="3 3"
              />
              <XAxis
                type="number"
                dataKey={plot.price.column}
                name={plot.price.label}
                stroke={stroke}
                tick={AXIS_TICK}
                domain={["dataMin", "dataMax"]}
              />
              <YAxis stroke={stroke} tick={AXIS_TICK} width={44} />
              <Tooltip {...tip} />
              <Legend wrapperStyle={LEGEND_STYLE} />
              <Area
                type="stepBefore"
                dataKey="_bid"
                name="Bids"
                stroke={up}
                fill={up}
                fillOpacity={0.25}
                isAnimationActive={false}
                connectNulls
              />
              <Area
                type="stepAfter"
                dataKey="_ask"
                name="Asks"
                stroke={down}
                fill={down}
                fillOpacity={0.25}
                isAnimationActive={false}
                connectNulls
              />
              {overlayElements(plot.overlays, theme)}
            </AreaChart>
          </ResponsiveContainer>
        </ChartFrame>
      );
    }

    default:
      return assertNever(plot);
  }
}

// ── the two block entry points ────────────────────────────────────────────────

/** A single `chart` block: the plot wrapped in its docked-controls/readouts card
 *  (frameless when it declares neither). The default export, lazy-loaded by the
 *  block dispatcher. */
export default function ChartBlock({ plot, dock, env }: {
  plot: Plot;
  dock: Dock;
  env: ChartEnvironment;
}): ReactNode {
  return (
    <ChartCard dock={dock} env={env}>
      <ChartPlot plot={plot} env={env} />
    </ChartCard>
  );
}

/** A `chartGroup` block: several linked charts stacked in ONE card with a single
 *  shared set of docked controls + readouts below every plot. The charts stack
 *  full-width (each needs the whole content column to stay legible); the shared
 *  controls/readouts flow in the same self-arranging `auto-fit` grid a single
 *  chart's card uses — so the author lists charts + controls and never touches
 *  layout, and the shared tunable reads as commanding the whole group. */
export function ChartGroupBlock({ title, plots, dock, env }: {
  title: string;
  plots: readonly Plot[];
  dock: Dock;
  env: ChartEnvironment;
}): ReactNode {
  return (
    <Box
      sx={{
        my: 1,
        border: 1,
        borderColor: "divider",
        borderRadius: 2,
        bgcolor: "background.paper",
        overflow: "hidden",
      }}
    >
      {title
        ? (
          <Typography
            variant="subtitle2"
            sx={{ px: 2, pt: 1.5, color: "text.secondary" }}
          >
            {title}
          </Typography>
        )
        : null}
      <Box sx={{ px: 1, pt: 1 }}>
        {plots.map((plot, i) => (
          <ChartPlot key={i} plot={plot} env={env} />
        ))}
      </Box>
      <ControlsGrid dock={dock} env={env} />
      <ReadoutsGrid readouts={dock.readouts} />
    </Box>
  );
}

function assertNever(x: never): never {
  throw new Error(`unhandled plot: ${JSON.stringify(x)}`);
}

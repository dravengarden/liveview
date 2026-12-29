// The block renderer — an exhaustive `switch` over `ResolvedBlock` into MUI.
// Every block is wrapped in its own error boundary, so a third-party failure in
// one block collapses to a small fallback tile and NEVER white-screens the page
// (§9 runtime resilience). Layout blocks preserve the fit invariant: `stack` is
// full-width, `metricGroup`/`columns` reflow to one column on narrow.

import { Component, lazy, type ReactNode, Suspense, useState } from "react";
import {
  Alert,
  Box,
  CircularProgress,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  Typography,
} from "@mui/material";
import type { AlertColor } from "@mui/material";
import type { ChartEnvironment } from "./charts.view.tsx";
import type { Inline, ProseLine } from "./prose.domain.ts";
import type { MetricValue, ResolvedBlock } from "./resolve.domain.ts";
import type { CalloutKind } from "liveview-renderer/expression";
import { WidgetView } from "./widgets.view.tsx";

// recharts is heavy — code-split it so only chapters with a chart pull the chunk.
const ChartBlock = lazy(() => import("./charts.view.tsx"));
const ChartGroupBlock = lazy(() =>
  import("./charts.view.tsx").then((m) => ({ default: m.ChartGroupBlock }))
);

export interface BlocksViewProps extends ChartEnvironment {
  readonly blocks: readonly ResolvedBlock[];
}

/** A resolved Interactive View document. */
export function BlocksView({ blocks, ...env }: BlocksViewProps): ReactNode {
  return <Box sx={{ my: 2 }}><BlockList blocks={blocks} env={env} /></Box>;
}

/** Why a document cannot be shown at all. */
export function DocumentAlert({ message }: { readonly message: string }): ReactNode {
  return <Alert severity="warning">{message}</Alert>;
}

/** The page around a document opened on its own: the reading column. */
export function DocumentPage(
  { columnWidth, children }: { readonly columnWidth: number; readonly children: ReactNode },
): ReactNode {
  return (
    <Box sx={{ flex: 1, overflow: "auto" }}>
      <Box sx={{ maxWidth: `${columnWidth}px`, mx: "auto", px: 2, py: 3 }}>
        {children}
      </Box>
    </Box>
  );
}

function FallbackTile({ msg }: { msg: string }): ReactNode {
  return (
    <Box
      sx={{
        p: 2,
        my: 1,
        borderRadius: 1,
        border: 1,
        borderColor: "divider",
        bgcolor: "background.paper",
      }}
    >
      <Typography variant="body2" color="text.secondary">
        {msg}
      </Typography>
    </Box>
  );
}

interface BoundaryProps {
  children: ReactNode;
  /** The resolved block. A new one means the signal or dataset inputs changed,
   *  so a failed block retries instead of staying collapsed for the rest of the
   *  session. */
  resetKey: unknown;
}

interface BoundaryState {
  failed: boolean;
  resetKey: unknown;
}

class BlockBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false, resetKey: this.props.resetKey };
  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }
  static getDerivedStateFromProps(
    props: BoundaryProps,
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    return Object.is(props.resetKey, state.resetKey)
      ? null
      : { failed: false, resetKey: props.resetKey };
  }
  override render(): ReactNode {
    return this.state.failed
      ? <FallbackTile msg="This block couldn't render." />
      : this.props.children;
  }
}

/** Render a list of blocks, each in its own boundary (so a sibling failure is
 *  isolated). */
function BlockList(
  { blocks, env }: { blocks: readonly ResolvedBlock[]; env: ChartEnvironment },
): ReactNode {
  return blocks.map((b, i) => (
    <BlockBoundary key={i} resetKey={b}>
      <BlockBody block={b} env={env} />
    </BlockBoundary>
  ));
}

function InlineText({ inline }: { inline: Inline }): ReactNode {
  switch (inline.kind) {
    case "strong":
      return <strong>{inline.text}</strong>;
    case "em":
      return <em>{inline.text}</em>;
    case "code":
      return <code>{inline.text}</code>;
    default:
      return inline.text;
  }
}

function headingVariant(level: number): "h4" | "h5" | "h6" {
  if (level <= 1) return "h4";
  if (level === 2) return "h5";
  return "h6";
}

function Prose({ lines }: { lines: readonly ProseLine[] }): ReactNode {
  return lines.map((line, i) => (
    <Typography
      key={i}
      variant={line.heading === null ? "body1" : headingVariant(line.heading)}
      sx={line.heading === null ? { my: 1 } : { mt: 2, mb: 1 }}
    >
      {line.inlines.map((inline, j) => <InlineText key={j} inline={inline} />)}
    </Typography>
  ));
}

// Each callout kind maps to a THEME palette channel (never a hardcoded colour),
// an emoji glyph, and — for `note`/`quote` — no MUI Alert at all, so a neutral
// aside doesn't shout like a green success banner. `success` is reserved for a
// genuinely CONFIRMED result; a plain explanation is `note`. `variant:"outlined"`
// keeps even the coloured ones restrained (a tinted left rule, not a filled bar).
const ALERT_STYLE: Record<
  Exclude<CalloutKind, "note" | "quote">,
  { severity: AlertColor; icon: string }
> = {
  info: { severity: "info", icon: "ℹ️" },
  tip: { severity: "success", icon: "💡" },
  success: { severity: "success", icon: "✅" },
  warning: { severity: "warning", icon: "⚠️" },
  danger: { severity: "error", icon: "🚫" },
};

function CalloutBlock(
  { kind, prose }: { kind: CalloutKind; prose: readonly ProseLine[] },
): ReactNode {
  const body = <Prose lines={prose} />;
  // `note` — a neutral aside: a subtle bordered card, no colour, no icon. This
  // is the default and the right choice for a plain explanation.
  if (kind === "note") {
    return (
      <Box
        sx={{
          my: 1,
          px: 2,
          py: 1,
          borderRadius: 1,
          border: 1,
          borderColor: "divider",
          bgcolor: "action.hover",
          color: "text.secondary",
        }}
      >
        {body}
      </Box>
    );
  }
  // `quote` — a definition/citation: a blockquote (thick left rule, italic,
  // muted), visually distinct from every alert.
  if (kind === "quote") {
    return (
      <Box
        component="blockquote"
        sx={{
          my: 1,
          ml: 0,
          pl: 2,
          py: 0.5,
          borderLeft: 4,
          borderColor: "primary.main",
          color: "text.secondary",
          fontStyle: "italic",
        }}
      >
        {body}
      </Box>
    );
  }
  const { severity, icon } = ALERT_STYLE[kind];
  return (
    <Alert
      severity={severity}
      variant="outlined"
      icon={<span aria-hidden>{icon}</span>}
      sx={{ my: 1, alignItems: "flex-start" }}
    >
      {body}
    </Alert>
  );
}

function MetricTile(
  { metric }: { metric: MetricValue },
): ReactNode {
  return (
    <Box
      sx={{
        p: 2,
        borderRadius: 1,
        border: 1,
        borderColor: "divider",
        bgcolor: "background.paper",
      }}
    >
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block" }}
      >
        {metric.label}
      </Typography>
      <Typography variant="h6" sx={{ wordBreak: "break-word" }}>
        {metric.value}
      </Typography>
    </Box>
  );
}

function TabsBlock(
  { tabs, env }: {
    tabs: Extract<ResolvedBlock, { block: "tabs" }>["tabs"];
    env: ChartEnvironment;
  },
): ReactNode {
  const [openTab, setOpenTab] = useState(0);
  const current = tabs[openTab];
  return (
    <Box sx={{ my: 1 }}>
      <Tabs
        value={openTab}
        onChange={(_e, v: number) => setOpenTab(v)}
        variant="scrollable"
        scrollButtons="auto"
        allowScrollButtonsMobile
      >
        {tabs.map((t, i) => <Tab key={i} label={t.title} />)}
      </Tabs>
      <Box sx={{ pt: 2 }}>
        {current
          ? <BlockList blocks={current.children} env={env} />
          : null}
      </Box>
    </Box>
  );
}

/** The fallback while the recharts chunk loads (chart height reserved so the
 *  page doesn't jump when it swaps in). */
function ChartLoading(): ReactNode {
  return (
    <Box
      sx={{
        my: 1,
        height: 300,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 1,
        bgcolor: "background.paper",
      }}
    >
      <CircularProgress size={28} />
    </Box>
  );
}

function TableBlock(
  { block }: { block: Extract<ResolvedBlock, { block: "table" }> },
): ReactNode {
  return (
    <Box sx={{ my: 1 }}>
      <TableContainer
        sx={{ border: 1, borderColor: "divider", borderRadius: 1 }}
      >
        <Table size="small" stickyHeader>
          <TableHead>
            <TableRow>
              {block.columns.map((c) => (
                <TableCell
                  key={c}
                  sx={{ fontWeight: 600, bgcolor: "background.paper" }}
                >
                  {c}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {block.rows.map((cells, i) => (
              <TableRow key={i} hover>
                {cells.map((text, j) => <TableCell key={j}>{text}</TableCell>)}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {block.more
        ? (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: "block", mt: 0.5 }}
          >
            {block.more}
          </Typography>
        )
        : null}
    </Box>
  );
}

function BlockBody(
  { block, env }: { block: ResolvedBlock; env: ChartEnvironment },
): ReactNode {
  const Control = env.Control ?? WidgetView;
  switch (block.block) {
    case "failed":
      return <FallbackTile msg={block.message} />;
    case "section":
      return <Box sx={{ my: 1 }}><Prose lines={block.prose} /></Box>;
    case "metric":
      return <MetricTile metric={block.metric} />;
    case "metricGroup":
      return (
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(9rem, 1fr))",
            gap: 2,
            my: 1,
          }}
        >
          {block.metrics.map((m, i) => <MetricTile key={i} metric={m} />)}
        </Box>
      );
    case "callout":
      return <CalloutBlock kind={block.kind} prose={block.prose} />;
    case "chart":
      return (
        <Suspense fallback={<ChartLoading />}>
          <ChartBlock plot={block.plot} dock={block.dock} env={env} />
        </Suspense>
      );
    case "chartGroup":
      return (
        <Suspense fallback={<ChartLoading />}>
          <ChartGroupBlock
            title={block.title}
            plots={block.plots}
            dock={block.dock}
            env={env}
          />
        </Suspense>
      );
    case "table":
      return <TableBlock block={block} />;
    case "input":
      return (
        <Box sx={{ my: 1 }}>
          <Control widget={block.widget} onAction={env.onAction} />
        </Box>
      );
    case "panel":
      return (
        <Box
          sx={{
            my: 1,
            px: 2,
            py: 1,
            border: 1,
            borderColor: "divider",
            borderRadius: 2,
            bgcolor: "background.paper",
          }}
        >
          {block.title
            ? (
              <Typography
                variant="subtitle2"
                sx={{ color: "text.secondary", mt: 0.5, mb: 1 }}
              >
                {block.title}
              </Typography>
            )
            : null}
          <BlockList blocks={block.children} env={env} />
        </Box>
      );
    case "stack":
      return (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 2, my: 1 }}>
          <BlockList blocks={block.children} env={env} />
        </Box>
      );
    case "columns": {
      const cols = Math.max(1, block.children.length);
      return (
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: {
              xs: "1fr",
              md: `repeat(${cols}, minmax(0, 1fr))`,
            },
            gap: 2,
            my: 1,
          }}
        >
          <BlockList blocks={block.children} env={env} />
        </Box>
      );
    }
    case "tabs":
      return <TabsBlock tabs={block.tabs} env={env} />;
    default:
      return assertNever(block);
  }
}

function assertNever(x: never): never {
  throw new Error(`unhandled block: ${JSON.stringify(x)}`);
}

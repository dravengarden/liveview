import { state } from "./state.catalog.ts";
import type { StateSpec } from "./contract.domain.ts";
import { namesOf, reads } from "./scope.domain.ts";
import { validate } from "./schema.domain.ts";
import { type Add, type Line, suggest } from "./check.ts";

const NAME = /^[A-Za-z_]\w*$/u;

export function checkState(input: unknown, line: Line, add: Add) {
  const issues = validate(state, input);
  issues.forEach((i) => add(line(i.path), i));
  if (issues.length > 0) return undefined;
  // SAFETY: validated against the state schema above.
  const spec = input as StateSpec;
  const names = namesOf(spec);
  const groups: Record<string, readonly string[]> = {
    controls: Object.keys(spec.controls ?? {}), data: Object.keys(spec.data ?? {}), values: Object.keys(spec.values ?? {}),
  };
  const seen = new Map<string, string>();
  for (const [group, keys] of Object.entries(groups)) {
    for (const key of keys) {
      if (!NAME.test(key)) add(line([group, key]), { code: "bad-name", message: `\`${key}\` cannot be a name; use letters, digits and _.` });
      if (seen.has(key)) add(line([group, key]), { code: "duplicate-name", message: `\`${key}\` is already the name of one of the ${seen.get(key)}.` });
      seen.set(key, group);
    }
  }
  for (const [name, c] of Object.entries(spec.controls ?? {})) {
    if (c.kind === "slider" && (c.min >= c.max || (c.step ?? 1) <= 0 || Math.max(Math.abs(c.min), Math.abs(c.max)) > 1e15)) {
      add(line(["controls", name]), { code: "bad-range", message: "Expected increasing slider bounds within ±1e15 and a positive step." });
    }
    if (c.kind === "slider" && (c.start < c.min || c.start > c.max)) add(line(["controls", name, "start"]), { code: "out-of-range", message: `\`${name}\` starts at ${c.start}, outside ${c.min} to ${c.max}.` });
    if (c.kind === "slider" && c.step && c.step > 0) {
      const steps = (c.start - c.min) / c.step;
      if (Math.abs(steps - Math.round(steps)) > 1e-7) {
        add(line(["controls", name, "start"]), { code: "off-step", message: "Expected a start value reachable from the minimum in whole steps." });
      }
    }
    if (c.kind === "choice" && !c.options.includes(c.start)) add(line(["controls", name, "start"]), { code: "not-an-option", message: `\`${name}\` starts at “${c.start}”, which is not one of its options.`, ...suggest(c.start, c.options) });
  }
  const edges = new Map<string, string[]>();
  const expression = (owner: string, text: string, path: readonly string[], rowColumns: readonly string[]): void => {
    const r = reads(text);
    if (r === null) return add(line(path), { code: "bad-expression", message: `\`${text}\` is not a valid expression.` });
    for (const [ds, column] of r.fields) {
      edges.set(owner, [...(edges.get(owner) ?? []), ds]);
      const columns = names.columns.get(ds);
      if (!columns) add(line(path), { code: "unknown-dataset", message: `\`${ds}\` is not a dataset here.`, ...suggest(ds, names.columns.keys()) });
      else if (!columns.includes(column)) add(line(path), { code: "unknown-column", message: `\`${ds}\` has no column \`${column}\`; it has ${columns.join(", ")}.`, ...suggest(column, columns) });
    }
    for (const { name: n, row } of r.names) {
      const inRow = row === undefined ? rowColumns : names.columns.get(row) ?? [];
      if (inRow.includes(n)) continue;
      edges.set(owner, [...(edges.get(owner) ?? []), n]);
      if (!names.values.has(n) && !names.columns.has(n)) add(line(path), { code: "unknown-name", message: `\`${n}\` is not defined.`, ...suggest(n, [...names.values, ...inRow]) });
    }
  };
  for (const [name, d] of Object.entries(spec.data ?? {})) {
    if (d.range && (d.range.step ?? 1) <= 0) add(line(["data", name, "range"]), { code: "bad-range", message: "Expected a positive range step." });
    for (const key of Object.keys(d.add ?? {})) {
      if (!NAME.test(key)) add(line(["data", name, "add", key]), { code: "bad-name", message: "Expected a column name made of letters, digits and _." });
    }
    const sources = [d.rows, d.range, d.of].filter((s) => s !== undefined).length;
    if (sources !== 1) add(line(["data", name]), { code: "one-source", message: `Dataset \`${name}\` needs exactly one of rows, range or of.` });
    if (d.of !== undefined) {
      edges.set(name, [d.of]);
      if (!Object.hasOwn(spec.data ?? {}, d.of)) add(line(["data", name, "of"]), { code: "unknown-dataset", message: `\`${d.of}\` is not a dataset here.`, ...suggest(d.of, names.columns.keys()) });
    }
    const columns = [...(names.columns.get(name) ?? [])];
    if (d.where) expression(name, d.where, ["data", name, "where"], columns);
    for (const [column, e] of Object.entries(d.add ?? {})) expression(name, e, ["data", name, "add", column], columns);
  }
  for (const [name, e] of Object.entries(spec.values ?? {})) expression(name, e, ["values", name], []);
  const cycle = findCycle(edges);
  if (cycle) add(line([Object.hasOwn(spec.values ?? {}, cycle[0] ?? "") ? "values" : "data", cycle[0] ?? ""]), { code: "cycle", message: `These depend on each other: ${cycle.join(" → ")}.` });
  return { spec, names };
}

function findCycle(edges: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const done = new Set<string>();
  const walk = (name: string, trail: readonly string[]): string[] | undefined => {
    const seen = trail.indexOf(name);
    if (seen >= 0) return [...trail.slice(seen), name];
    if (done.has(name)) return undefined;
    for (const next of edges.get(name) ?? []) {
      const found = walk(next, [...trail, name]);
      if (found) return found;
    }
    done.add(name);
    return undefined;
  };
  for (const name of edges.keys()) {
    const found = walk(name, []);
    if (found) return found;
  }
  return undefined;
}

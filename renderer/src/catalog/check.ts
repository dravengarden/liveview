import type { Props, RefKind } from "./contract.domain.ts";
import type { Names } from "./scope.domain.ts";
import { type Issue, nearest } from "./schema.domain.ts";

export type Line = (path: readonly (string | number)[]) => number;
export type Add = (line: number, issue: Omit<Issue, "path">) => void;

export function at(value: unknown, path: readonly string[], trail: readonly (string | number)[] = []): { value: unknown; path: readonly (string | number)[] }[] {
  const [head, ...rest] = path;
  if (head === undefined) return value === undefined ? [] : [{ value, path: trail }];
  if (head === "*") return Array.isArray(value) ? value.flatMap((v, i) => at(v, rest, [...trail, i])) : [];
  if (typeof value !== "object" || value === null) return [];
  if (!Object.hasOwn(value, head)) return [];
  return at((value as Record<string, unknown>)[head], rest, [...trail, head]);
}

export const suggest = (word: string, options: Iterable<string>): { hint?: string } => {
  const near = nearest(word, [...options]);
  return near ? { hint: `Did you mean ${near}?` } : {};
};

export const refs = (add: Add, map: Readonly<Record<string, RefKind>> | undefined, props: Props, names: Names | undefined, ids: readonly string[] | undefined, line: (p: readonly (string | number)[]) => number): void => {
  for (const [path, kind] of Object.entries(map ?? {})) {
    for (const { value, path: found } of at(props, path.split("."))) {
      if (typeof value !== "string") continue;
      const fail = (code: string, message: string, options: Iterable<string>): void => add(line(found), { code, message, ...suggest(value, options) });
      if (kind === "diagram-node") {
        if (ids === undefined) continue; // already reported as wrong-content
        for (const word of value.split(/[\s,]+/u).filter(Boolean)) {
          if (!ids.includes(word)) add(line(found), { code: "unknown-node", message: `The diagram has no node \`${word}\`; it has ${ids.join(", ") || "none"}.`, ...suggest(word, ids) });
        }
      } else if (!names) continue;
      else if (kind === "dataset" && !names.columns.has(value)) fail("unknown-dataset", `\`${value}\` is not a dataset here.`, names.columns.keys());
      else if (kind === "number" && !names.numbers.has(value)) fail("unknown-name", `\`${value}\` is not a number defined here.`, names.numbers);
      else if (kind === "control" && !names.controls.has(value)) fail("unknown-name", `\`${value}\` is not a control here.`, names.controls);
      else if (kind === "column") {
        const columns = names.columns.get(String(props["data"]));
        if (columns && !columns.includes(value)) fail("unknown-column", `\`${String(props["data"])}\` has no column \`${value}\`; it has ${columns.join(", ")}.`, columns);
      }
    }
  }
};

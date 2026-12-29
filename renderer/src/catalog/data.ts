import { isMap, isNode, isSeq, LineCounter, parseDocument } from "yaml";
import type { Add, Line } from "./check.ts";
import type { Props } from "./contract.domain.ts";

export function data(body: string, start: number, add: Add): { props: Props; line: Line } | undefined {
  const counter = new LineCounter();
  const doc = parseDocument(body, { lineCounter: counter, prettyErrors: false, version: "1.2" });
  const errors = [...doc.errors, ...doc.warnings];
  for (const issue of errors) add(start + counter.linePos(issue.pos[0]).line, { code: "bad-yaml", message: issue.message });
  if (errors.length) return;
  const places = new Map<string, number>();
  const mark = (key: unknown, path: string) => {
    if (isNode(key) && key.range) places.set(path, start + counter.linePos(key.range[0]).line);
  };
  const visit = (node: unknown, path: string): void => {
    if (isMap(node)) for (const pair of node.items) {
      const next = path + "." + String(pair.key);
      mark(pair.key, next);
      visit(pair.value, next);
    }
    if (isSeq(node)) node.items.forEach((item, i) => {
      mark(item, path + "." + i);
      visit(item, path + "." + i);
    });
  };
  try {
    visit(doc.contents, "");
    const props: unknown = doc.toJS({ maxAliasCount: 0 });
    if (props && typeof props === "object" && !Array.isArray(props)) {
      // SAFETY: the document root is a mapping. Values are checked by the entry schema.
      return { props: props as Props, line: path => places.get("." + path.join(".")) ?? start };
    }
    add(start, { code: "wrong-type", message: "Expected a mapping of props." });
  } catch {
    add(start, { code: "bad-yaml", message: "Expected plain YAML data without aliases." });
  }
  return undefined;
}

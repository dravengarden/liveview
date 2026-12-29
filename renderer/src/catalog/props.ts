import type { RawBlock } from "../core/model.domain.ts";
import type { Add } from "./check.ts";
import type { ChildSpec, CatalogEntry, Props } from "./contract.domain.ts";
import { coerce } from "./schema.domain.ts";

export function header(raw: RawBlock, entry: CatalogEntry | ChildSpec, defaults: Props, add: Add): Props {
  const { line, head, name } = raw;
  const props: Record<string, unknown> = { ...defaults, ...raw.preset };
  const attrs = /\{([^{}]*)\}\s*$/u.exec(head);
  if (!attrs && /[{}]/.test(head)) add(line, { code: "bad-attribute", message: "Expected a final {name=value} group." });
  const label = (attrs ? head.slice(0, attrs.index) : head).trim();
  if (label) {
    if (entry.label) props[entry.label] = label;
    else add(line, { code: "unexpected-label", message: name + " takes no title." });
  }
  const input = attrs?.[1] ?? "";
  const attr = /(?:^|(?<=\s))([A-Za-z][\w-]*)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?(?=\s|$)/gu;
  let last = 0;
  const gap = (end: number) => {
    if (input.slice(last, end).trim()) add(line, { code: "bad-attribute", message: "Expected a flag or name=value." });
  };
  for (const match of input.matchAll(attr)) {
    gap(match.index);
    last = match.index + match[0].length;
    const key = match[1]!;
    if (Object.hasOwn(props, key)) add(line, { code: "duplicate-prop", message: "Give " + key + " only once." });
    props[key] = coerce(entry.props.properties?.[key], match[2] ?? match[3] ?? match[4] ?? "");
  }
  gap(input.length);
  return props;
}

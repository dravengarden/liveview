import type { Json, Problem } from "../contract/component.domain.ts";
import { canonicalText } from "../core/canonical-text.domain.ts";
import { type Catalog, readBlocks, type Readers } from "../core/catalog.ts";
import type { Block, RawBlock, SourceBlock } from "../core/model.domain.ts";
import { type Add, at, refs, suggest } from "./check.ts";
import type { CatalogEntry, Props } from "./contract.domain.ts";
import type { Registration } from "./definition.ts";
import { header } from "./props.ts";
import { validate } from "./schema.domain.ts";
import type { Names, Reading } from "./scope.domain.ts";

export function rawBlocks(tree: readonly SourceBlock[]): RawBlock[] {
  const found: RawBlock[] = [];
  const visit = (block: SourceBlock): void => {
    if (block.kind === "raw") {
      found.push(block);
      if (typeof block.body !== "string") block.body.forEach(visit);
    }
    if ("blocks" in block) block.blocks.forEach(visit);
    if (block.kind === "list") block.items.forEach(item => item.blocks.forEach(visit));
    if (block.kind === "table") for (const row of [...block.head, ...block.rows]) {
      for (const cell of row) cell.blocks.forEach(visit);
    }
  };
  tree.forEach(visit);
  return found;
}

type Syntax = Omit<Catalog, "get" | "read">;
interface Context {
  readonly names?: Names;
  readonly reading?: Reading;
  readonly parent?: CatalogEntry;
  readonly nodes?: readonly string[] | number;
}

/** Each read owns its scopes, positions and diagnostics. Only the definitions are shared. */
export function createCatalog(syntax: Syntax, registrations: readonly Registration[]): Catalog {
  const registry = new Map<string, Registration>();
  for (const r of registrations) {
    registry.set(r.entry.name, r);
    if (r.entry.sourceFence) registry.set(r.entry.sourceFence, r);
    for (const alias of Object.keys(r.entry.aliases ?? {})) registry.set(alias, r);
  }
  return {
    ...syntax,
    get(name, version) {
      const r = registry.get(name);
      return r?.entry.version === version && name === r.entry.name ? r.definition : undefined;
    },
    async read(tree, lang) {
      const problems: Problem[] = [];
      const add: Add = (line, issue) => problems.push({ line, column: 1, level: "error", ...issue });
      const all = rawBlocks(tree);
      const scoped = all.some(raw => registry.get(raw.name)?.entry.scope);
      const scope = scoped ? await import("./scope.domain.ts") : undefined;
      const checker = scoped ? await import("./check-state.ts") : undefined;
      const needsData = all.some(raw => typeof raw.body === "string" &&
        (raw.name === "state" ? scoped : !registry.get(raw.name)?.entry.sourceFence));
      const yaml = needsData ? await import("./data.ts") : undefined;
      const states = new Map<RawBlock, Props>();
      const targets = new Map<RawBlock, readonly string[] | number>();
      await Promise.all(all.map(async raw => {
        const accepts = registry.get(raw.name)?.entry.content?.accepts;
        if (typeof raw.body === "string" || (accepts !== "diagram" && accepts !== "diagram-or-code" && accepts !== "code")) return;
        const wrapped = raw.body.find(b => b.kind === "raw" && registry.get(b.name)?.entry.content?.accepts === "code");
        const source = accepts === "diagram-or-code" && wrapped?.kind === "raw" && typeof wrapped.body !== "string"
          ? wrapped.body : raw.body;
        const listing = source.find(b => b.kind === "listing");
        if (accepts !== "diagram" && listing) {
          if (listing.text) targets.set(raw, listing.text.split("\n").length);
          return;
        }
        if (accepts === "code") return;
        const picture = raw.body.find(b => b.kind === "raw" && registry.get(b.name)?.entry.sourceFence);
        if (picture?.kind !== "raw") return;
        const description = await registry.get(picture.name)!.definition.describe({ props: { source: String(picture.body) }, lang });
        targets.set(raw, description.targets.map(t => t.key.replace(/^node:/, "")));
      }));

      function readers(context: Context): Readers {
        let position = 0;
        return {
          value(source, line) {
            if (!context.reading) return;
            const key = /^\{\{\s*([A-Za-z_]\w*)/.exec(source)?.[1] ?? "";
            if (!context.names?.values.has(key)) {
              add(line, { code: "unknown-name", message: "Expected a name defined in this scope, got " + source + ".",
                ...suggest(key, context.names?.values ?? []) });
              return;
            }
            const value = context.reading.text(source);
            return { kind: "value", source, text: value === "—" ? (/^zh/i.test(lang) ? "暂无结果" : "Not available") : value };
          },
          children(raw, body) {
            const parent = registry.get(raw.name)?.entry;
            const nested = { ...context, ...(parent ? { parent } : {}), ...(targets.has(raw) ? { nodes: targets.get(raw)! } : {}) };
            if (!parent?.scope || !scope || !checker) return readBlocks(body, readers(nested));
            const declarations = body.filter((b): b is RawBlock => b.kind === "raw" && b.name === "state");
            const first = declarations[0];
            if (!first) add(raw.line, { code: "missing-state", message: "Expected one state fence." });
            for (const extra of declarations.slice(1)) add(extra.line, { code: "duplicate-state", message: "Use one state fence." });
            const parsed = first && yaml?.data(String(first.body), first.line, add);
            const checked = parsed && checker.checkState(parsed.props, parsed.line, add);
            const rest = body.filter(b => b.kind !== "raw" || b.name !== "state");
            if (!checked || !parsed) return readBlocks(rest, readers({ parent }));
            states.set(raw, parsed.props);
            const model = scope.openScope(checked.spec);
            const reading = scope.read(model, scope.startOf(model));
            return readBlocks(rest, readers({ parent, names: checked.names, reading }));
          },
          block(raw, children) {
            const { line, name, body } = raw;
            const entry = registry.get(name)?.entry;
            if (!entry) {
              if (name === "state") add(line, { code: "outside-scope", message: "A state fence requires a component that opens a scope." });
              else {
                const options = [...Object.keys(syntax.containers), ...Object.values(syntax.containers).flat()];
                add(line, { code: "unknown-component", message: "Unknown component " + name + ". Expected " + options.join(", ") + ".", ...suggest(name, options) });
              }
              return { kind: "quote", line, blocks: typeof body === "string"
                ? [{ kind: "paragraph", line, content: [{ kind: "code", text: body }] }] : children };
            }
            const child = context.parent?.children?.[name];
            const spec = child ?? entry;
            const parsed = typeof body === "string" && !entry.sourceFence ? yaml?.data(body, line, add) : undefined;
            const place = parsed?.line ?? (() => line);
            const props: Props = typeof body === "string" ? entry.sourceFence ? { source: body } : parsed?.props ?? {}
              : header(raw, spec, entry.aliases?.[name] ?? {}, add);
            const input = raw.preset && "title" in raw.preset
              ? { ...props, title: props["title"] || (/^zh/i.test(lang) ? "详情" : "Details") } : props;
            if (!raw.preset || !("title" in raw.preset)) {
              for (const issue of validate(spec.props, input)) add(place(issue.path), issue);
            }
            if (entry.needsScope && !context.reading) add(line, { code: "outside-scope", message: "Expected an enclosing state scope." });
            refs(add, spec.refs, props, context.names, context.nodes, place);
            const bound: Record<string, unknown> = {};
            if (context.reading) for (const [path, kind] of Object.entries(spec.refs ?? {})) {
              if (kind === "column" || kind === "diagram-node") continue;
              for (const { value } of at(props, path.split("."))) {
                const key = String(value);
                bound[key] = context.reading.rows(key) ?? context.reading.number(key) ??
                  context.reading.controls.find(c => c.name === key)?.value ?? null;
              }
            }

            const items: Block[] = [];
            const content = children.filter(b => {
              if (b.kind !== "component" || !entry.children?.[b.name]) return true;
              items.push(b);
              return false;
            });
            for (const [key, rule] of Object.entries(entry.children ?? {})) {
              const matches = items.filter(b => b.kind === "component" && b.name === key);
              if (matches.length < rule.min) add(line, { code: "too-few", message: name + " needs at least " + rule.min + " " + key + " children." });
              if (matches.length > rule.max) add(matches[rule.max]!.line, { code: "too-many", message: name + " accepts at most " + rule.max + " " + key + " children." });
            }
            if (entry.oneOf && entry.oneOf.filter(k => k === "content" ? content.length : Object.hasOwn(props,k)).length !== 1) {
              add(line, { code: "one-source", message: "Expected exactly one of " + entry.oneOf.join(", ") + "." });
            }
            const table = entry.content?.accepts === "table" && content.find(b => b.kind === "table");
            if (table && (content.length !== 1 || table.head.length !== 1)) {
              add(table.line, { code: "wrong-content", message: "Expected one table with one header row." });
            }
            if (!raw.preset && !content.length && (child || (entry.content?.min && !entry.oneOf))) {
              add(line, { code: "empty", message: "Expected content in " + name + "." });
            } else if (content.length && !child && (!entry.content || (entry.content.accepts === "table" && !table) ||
                ((entry.content.accepts === "diagram" || entry.content.accepts === "diagram-or-code") &&
                  (content.length !== 1 || !targets.has(raw))))) {
              add(line, { code: "wrong-content", message: "Expected " + (entry.content?.accepts ?? Object.keys(entry.children ?? {}).join(", ")) + " in " + name + "." });
            }
            const slots: Record<string, readonly Block[]> = {};
            const first = content[0];
            const enriched: Record<string, unknown> = { ...input, ...(child ? { position: ++position } : {}),
              ...(states.has(raw) ? { state: states.get(raw) } : {}),
              ...(table ? { table: [...table.head, ...table.rows].map(row => row.map(cell => canonicalText(cell.content))) } : {}),
              ...(Object.keys(bound).length ? { bound } : {}) };
            const layout = registry.get(name)?.layout;
            if (layout) Object.assign(slots, layout(content, enriched));
            else if (entry.content?.accepts === "media") {
              const diagram = first?.kind === "component" && registry.get(first.name)?.entry.sourceFence;
              if (first && first.kind !== "image" && !diagram) {
                add(line, { code: "wrong-content", message: "Expected one image or diagram before the caption." });
              }
              if (first?.kind === "image" && !first.image.alt.trim()) {
                add(first.line, { code: "missing-alt", message: "Expected alternative text for the image." });
              }
              for (const part of content.slice(1)) {
                if (part.kind === "image" || part.kind === "component") {
                  add(part.line, { code: "wrong-content", message: "Expected caption prose after the image." });
                }
              }
              slots["body"] = first ? [first] : [];
              slots["caption"] = content.slice(1);
            } else if (entry.content?.accepts === "code") {
              if (content.length !== 1 || first?.kind !== "listing" || !first.text) {
                add(line, { code: "wrong-content", message: "Expected a single nonempty code block before the notes." });
                slots["body"] = content;
              } else {
                slots["body"] = [{ ...first, spoken: "", meta: first.meta + " line-numbers" }];
              }
            } else if (!table && (content.length || (entry.content && entry.content.accepts !== "table") || child)) slots["body"] = content;
            if (entry.children) slots["items"] = items;
            // SAFETY: values originate in plain YAML, scalar attributes or the expression kernel.
            return { kind: "component", name: entry.name, version: entry.version, line, props: enriched as Json, slots,
              ...(entry.sourceFence ? { fallbackSource: String(body) } : {}) };
          },
        };
      }
      return { blocks: readBlocks(tree, readers({})), problems };
    },
  };
}

import type { FootnoteDefinition, Nodes, RootContent } from "mdast";
import type { Extension as TreeExtension, Handle } from "mdast-util-from-markdown";
import type { Construct, Extension, State } from "micromark-util-types";
import { textDigest } from "../contract/digest.domain.ts";
import type { Inline, ListItem, RawBlock, SourceBlock } from "./model.domain.ts";
import type { Place, Report } from "./problem.domain.ts";

declare module "micromark-util-types" {
  interface Token { noteLabel?: string }
  interface TokenTypeMap {
    noteDefinition: "noteDefinition";
    notePrefix: "notePrefix";
    noteCall: "noteCall";
  }
}

// A document construct lets Markdown itself handle nested blocks, lazy
// continuation lines, quoted definitions and code examples.
export function noteSyntax(source: string): Extension {
  const label = /\[\^((?:\\[[\]\\]|[^\s[\]\\]){1,999})\]/y;
  const marker = (definition: boolean): Construct => ({
    tokenize(effects, ok, nok) {
      label.lastIndex = this.now().offset;
      const noteLabel = label.exec(source)?.[1];
      if (!noteLabel || (definition && source[label.lastIndex] !== ":")) return nok;
      const end = label.lastIndex + Number(definition);
      const type = definition ? "notePrefix" : "noteCall";
      const step: State = code => {
        if (code === null) return nok(code);
        effects.consume(code);
        if (this.now().offset < end) return step;
        effects.exit(type);
        return ok;
      };
      return code => {
        if (definition) effects.enter("noteDefinition", { _container: true, noteLabel });
        effects.enter(type, { noteLabel });
        return step(code);
      };
    },
  });
  const definition: Construct = {
    ...marker(true),
    continuation: {
      tokenize(effects, ok, nok) {
        let spaces = 0;
        const indent: State = code => {
          if (code === 32 || code === -2 || code === -1) {
            if (!spaces) effects.enter("linePrefix");
            effects.consume(code);
            if (++spaces < 4) return indent;
            effects.exit("linePrefix");
            return ok;
          }
          if (spaces) effects.exit("linePrefix");
          return code === null || code < -2 ? ok(code) : nok(code);
        };
        return indent;
      },
    },
    exit(effects) { effects.exit("noteDefinition"); },
  };
  return { document: { 91: definition }, text: { 91: marker(false) } };
}

const enter: Handle = function (token) {
  const label = token.noteLabel!;
  const identifier = label.toLowerCase().toUpperCase();
  if (token.type === "noteCall") this.enter({ type: "footnoteReference", identifier, label }, token);
  else this.enter({ type: "footnoteDefinition", identifier, label, children: [] }, token);
};
const exit: Handle = function (token) { this.exit(token); };
export const noteTree: TreeExtension = {
  enter: { noteDefinition: enter, noteCall: enter },
  exit: { noteDefinition: exit, noteCall: exit },
};

export function notesIn(nodes: readonly Nodes[], source: string, namespace: string | undefined, report: Report, lang: string) {
  const title = /^zh(?:-|$)/i.test(lang) ? "脚注 " : "Footnote ";
  const prefix = "fn:" + textDigest(namespace ?? source) + ":";
  const definitions = new Map<string, FootnoteDefinition>();
  const visit = (node: Nodes): void => {
    if (node.type === "footnoteDefinition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if ("children" in node) node.children.forEach(visit);
  };
  nodes.forEach(visit);
  const used = new Map<string, { number: number; calls: string[] }>();
  return {
    reference(identifier: string, literal: string, place: Place): Inline {
      if (!definitions.has(identifier)) {
        report("missing-footnote", place, `There is no definition for ${literal}.`, `Add ${literal}: followed by the note.`);
        return { kind: "text", text: literal };
      }
      const note = used.get(identifier) ?? { number: used.size + 1, calls: [] };
      used.set(identifier, note);
      const id = prefix + note.number;
      const call = id + ":" + (note.calls.length + 1);
      note.calls.push(call);
      const { number } = note;
      return { kind: "link", href: "#" + id, bare: false, call: { id: call, number },
        title: title + number, children: [{ kind: "text", text: String(number) }] };
    },
    append(body: readonly SourceBlock[], read: (children: readonly RootContent[]) => readonly SourceBlock[]): readonly SourceBlock[] {
      const items: ListItem<RawBlock>[] = [];
      // Following references in notes may append to the queue. Each definition
      // is visited once, even for a cycle.
      for (const [key, note] of used) {
        const def = definitions.get(key)!;
        items.push({ line: def.position!.start.line, task: null, content: [], blocks: read(def.children),
          note: { id: prefix + note.number, ...note } });
      }
      for (const [key, def] of definitions) {
        const { line, column } = def.position!.start;
        if (!used.has(key)) report("unused-footnote", { line, column }, `Footnote [^${def.label}] has no reference.`, "Reference the note or remove its definition.");
      }
      return items.length ? [...body, { kind: "list", start: 1, line: items[0]!.line, items, notes: true }] : body;
    },
  };
}

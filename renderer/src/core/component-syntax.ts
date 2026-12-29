import type { Extension as TreeExtension, Handle } from "mdast-util-from-markdown";
import type { Construct, Extension, State } from "micromark-util-types";
import type { Catalog } from "./catalog.ts";
import type { RawBlock, SourceBlock } from "./model.domain.ts";
import type { Report } from "./problem.domain.ts";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    rawValue: "rawValue";
    directive: "directive";
  }
}

declare module "mdast" {
  interface RootContentMap {
    rawValue: PhrasingContentMap["rawValue"];
    directive: BlockContentMap["directive"];
  }
  interface PhrasingContentMap {
    rawValue: Literal & { type: "rawValue" };
  }
  interface BlockContentMap {
    directive: Literal & { type: "directive" };
  }
}

const enter: Handle = function (token) {
  const value = this.sliceSerialize(token);
  if (token.type === "directive") this.enter({ type: "directive", value }, token);
  else this.enter({ type: "rawValue", value: this.data.inTable ? value.replaceAll("\\|", "|") : value }, token);
};
const exit: Handle = function (token) { this.exit(token); };

export const componentTree: TreeExtension = {
  enter: { rawValue: enter, directive: enter },
  exit: { rawValue: exit, directive: exit },
};

/** Use Markdown's own flow and text contexts so examples inside code or TeX stay literal. */
export function componentSyntax(source: string, containers: Catalog["containers"], strict = false): Extension[] {
  const extensions: Extension[] = [];
  if (source.includes("{{")) {
    // Cache the next closing pair even for a line of thousands of unmatched openings.
    const boundary = /}}|\n/g;
    let through = -1;
    let end = -1;
    const raw: Construct = {
      tokenize(effects, ok, nok) {
        const at = this.now().offset;
        if (!source.startsWith("{{", at)) return nok;
        if (through < at + 2) {
          boundary.lastIndex = at + 2;
          const match = boundary.exec(source);
          through = match?.index ?? source.length;
          end = match?.[0] === "}}" ? through : -1;
        }
        if (end < 0) return nok;
        const consume: State = code => {
          if (code === null || code < -2) return nok(code);
          effects.consume(code);
          if (this.now().offset < end + 2) return consume;
          effects.exit("rawValue");
          return ok;
        };
        return code => {
          effects.enter("rawValue");
          return consume(code);
        };
      },
    };
    extensions.push({ text: { 123: raw } });
  }
  if (Object.keys(containers).length && source.includes(":::")) {
    const names = new Set([...Object.keys(containers), ...Object.values(containers).flat()]);
    const opener = /:::([\w-]*)(?=[ \t\n]|$)/y;
    const directive: Construct = {
      concrete: true,
      tokenize(effects, ok, nok) {
        opener.lastIndex = this.now().offset;
        const name = opener.exec(source)?.[1];
        if (name === undefined || (!strict && name && !names.has(name))) return nok;
        const consume: State = code => {
          if (code === null || code < -2) {
            effects.exit("directive");
            return ok(code);
          }
          effects.consume(code);
          return consume;
        };
        return code => {
          effects.enter("directive");
          return consume(code);
        };
      },
    };
    extensions.push({ flow: { 58: directive } });
  }
  return extensions;
}

interface Frame {
  readonly block: RawBlock;
  readonly children: SourceBlock[];
  readonly implicit: boolean;
}

/** A named child closes at its next sibling or at its parent's closing line. */
export function groupContainers(
  blocks: readonly SourceBlock[], containers: Catalog["containers"], report: Report,
): readonly SourceBlock[] {
  const roots: SourceBlock[] = [];
  const stack: Frame[] = [];
  const current = () => stack.at(-1)?.children ?? roots;
  const problem = (line: number, message: string) => report("component-syntax", { line, column: 1 }, message);
  let overflow = 0;
  for (const block of blocks) {
    if (block.kind !== "raw" || block.preset || typeof block.body === "string") {
      current().push(block);
      continue;
    }
    const { name, line } = block;
    if (overflow || (stack.length >= 100 && name)) {
      if (!overflow) problem(line, "More than 100 nested containers.");
      overflow += name ? 1 : -1;
      continue;
    }
    if (!name) {
      if (stack.at(-1)?.implicit) stack.pop();
      if (!stack.pop()) problem(line, "Unexpected closing line.");
      continue;
    }
    const parent = stack.at(stack.at(-1)?.implicit ? -2 : -1)?.block.name;
    const implicit = parent !== undefined && Object.hasOwn(containers, parent) && containers[parent]!.includes(name);
    if (implicit && stack.at(-1)?.implicit) stack.pop();
    if (!implicit && Object.values(containers).some(list => list.includes(name))) problem(line, `Unexpected child ${name}.`);
    const children: SourceBlock[] = [];
    current().push({ ...block, body: children });
    stack.push({ block, children, implicit });
  }
  for (const { block, implicit } of stack) {
    if (!implicit) problem(block.line, `Missing closing line for ${block.name}.`);
  }
  return roots;
}

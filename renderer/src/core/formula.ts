import type { Extension as TreeExtension, Handle } from "mdast-util-from-markdown";
import type { Construct, Extension, State } from "micromark-util-types";
import { formulaEnds } from "./formula-syntax.domain.ts";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    formulaData: "formulaData";
    formulaBreak: "formulaBreak";
    formula: "formula";
    display: "display";
  }
}

declare module "mdast" {
  interface RootContentMap {
    formula: PhrasingContentMap["formula"];
    display: BlockContentMap["display"];
  }
  interface PhrasingContentMap {
    formula: Literal & { type: "formula"; inCell: boolean };
  }
  interface BlockContentMap {
    display: Literal & { type: "display" };
  }
}

/** A display occupies whole lines. Look for its end before interrupting a
 * paragraph, so a missing fence cannot consume the rest of the document. */
export function formulaSyntax(source: string): Extension[] {
  if (!source.includes("$")) return [];
  const ends = formulaEnds(source);
  const construct = (kind: "formula" | "display"): Construct => ({
    concrete: kind === "display",
    previous: (code) => code !== 36,
    tokenize(effects, ok, nok) {
      const start = this.now().offset;
      const end = ends.get(start);
      if (end === undefined) return nok;
      if (kind === "display" && (source[start + 1] !== "$" || !/^[ \t]*(?:\n|$)/.test(source.slice(end)))) return nok;
      const tail: State = (code) => {
        if (code === 32 || code === -2 || code === -1) {
          effects.consume(code);
          return tail;
        }
        effects.exit(kind);
        return ok(code);
      };
      let data = false;
      const consume: State = (code) => {
        if (code === null || this.now().offset >= end) return nok(code);
        // Micromark splits containers at leaf tokens that span a line break.
        // Each chunk needs more than a lone exit event, including the last line.
        if (code < -2) {
          if (data) effects.exit("formulaData");
          data = false;
          effects.enter("formulaBreak");
        } else if (!data) {
          effects.enter("formulaData");
          data = true;
        }
        effects.consume(code);
        if (code < -2) effects.exit("formulaBreak");
        if (this.now().offset < end) return consume;
        effects.exit("formulaData");
        if (kind === "display") return tail;
        effects.exit(kind);
        return ok;
      };
      return (code) => {
        effects.enter(kind);
        return consume(code);
      };
    },
  });
  return [{ text: { 36: construct("formula") }, flow: { 36: construct("display") } }];
}

const enter: Handle = function (token) {
  const value = this.sliceSerialize(token).trimEnd();
  if (token.type === "display") this.enter({ type: "display", value }, token);
  else this.enter({ type: "formula", value, inCell: this.data.inTable === true }, token);
};
const exit: Handle = function (token) {
  this.exit(token);
};

export const formulaTree: TreeExtension = {
  enter: { formula: enter, display: enter },
  exit: { formula: exit, display: exit },
};

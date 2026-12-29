// The `state` fence: the only place where content declares something that
// changes. It is part of the grammar, not a component, so it is not in the
// registry; its schema is exported with the catalog all the same.

import type { JsonSchema } from "./contract.domain.ts";
import { either, flag, list, names, number, object, oneOf, text } from "./schema.ts";

const label = text("what the reader is changing", 60);
const expression: JsonSchema = { type: "string", minLength: 1, maxLength: 300 };
const name: JsonSchema = { type: "string" };

const control = either(
  object({ kind: oneOf(["slider"]), label, min: number(), max: number(), start: number() }, { step: number(), unit: { type: "string", maxLength: 16 } }),
  object({ kind: oneOf(["toggle"]), label, start: flag() }),
  object({ kind: oneOf(["choice"]), label, options: list(name, { min: 2, max: 6 }), start: name }),
);
const dataset = object({}, {
  rows: list(names(either(name, number(), flag())), { min: 1, max: 500 }),
  range: object({ name, from: number(), to: number() }, { step: number() }),
  of: name,
  where: expression,
  add: names(expression),
});

export const state = object({}, { controls: names(control), data: names(dataset), values: names(expression) });

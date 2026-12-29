// A generic validator for the exported JSON Schema subset. It knows no
// component; every message is built from the schema and the value.

import type { JsonSchema } from "./contract.domain.ts";

export interface Issue {
  readonly path: readonly (string | number)[];
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
}

export function nearest(word: string, options: readonly string[]): string | undefined {
  let best: string | undefined;
  let score = Infinity;
  for (const option of options) {
    const d = distance(word.toLowerCase(), option.toLowerCase());
    if (d < score) [best, score] = [option, d];
  }
  return best;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

const kindOf = (v: unknown): string =>
  v === null ? "nothing" : Array.isArray(v) ? "a list" : typeof v === "object" ? "a mapping" : `${typeof v} ${JSON.stringify(v)}`;

const TYPE_LABEL: Record<string, string> = {
  object: "a mapping", array: "a list", string: "text", number: "a number", integer: "a whole number", boolean: "true or false",
};

function hasType(schema: JsonSchema, v: unknown): boolean {
  switch (schema.type) {
    case "object": return typeof v === "object" && v !== null && !Array.isArray(v);
    case "array": return Array.isArray(v);
    case "integer": return Number.isInteger(v);
    case "number": return typeof v === "number" && Number.isFinite(v);
    case undefined: return true;
    default: return typeof v === schema.type;
  }
}

const dotted = (path: readonly (string | number)[]): string => path.length === 0 ? "the block" : `\`${path.join(".")}\``;

export function validate(schema: JsonSchema, value: unknown, path: readonly (string | number)[] = []): Issue[] {
  if (schema.anyOf) return validateUnion(schema.anyOf, value, path);
  if (!hasType(schema, value)) {
    return [{ path, code: "wrong-type", message: `${dotted(path)} must be ${TYPE_LABEL[schema.type ?? ""]}, not ${kindOf(value)}.` }];
  }
  if (schema.enum && !schema.enum.includes(value as string)) {
    const near = nearest(String(value), schema.enum.map(String));
    return [{
      path, code: "not-an-option",
      message: `${dotted(path)} is ${JSON.stringify(value)}; use one of ${schema.enum.join(", ")}.`,
      ...(near ? { hint: `Did you mean ${near}?` } : {}),
    }];
  }
  const out: Issue[] = [];
  const bound = (bad: boolean, message: string): void => {
    if (bad) out.push({ path, code: "out-of-range", message: `${dotted(path)} ${message}.` });
  };
  if (typeof value === "number") {
    bound(schema.minimum !== undefined && value < schema.minimum, `must be at least ${schema.minimum}`);
    bound(schema.maximum !== undefined && value > schema.maximum, `must be at most ${schema.maximum}`);
  }
  if (typeof value === "string") {
    bound(schema.minLength !== undefined && value.length < schema.minLength, "must not be empty");
    bound(schema.maxLength !== undefined && value.length > schema.maxLength, `is ${value.length} characters; the limit is ${schema.maxLength}`);
  }
  if (Array.isArray(value)) {
    bound(schema.minItems !== undefined && value.length < schema.minItems, `needs at least ${schema.minItems} entries`);
    bound(schema.maxItems !== undefined && value.length > schema.maxItems, `has ${value.length} entries; the limit is ${schema.maxItems}`);
    const { items } = schema;
    if (items) value.forEach((v, i) => out.push(...validate(items, v, [...path, i])));
  } else if (typeof value === "object" && value !== null) {
    const known = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) {
        out.push({ path, code: "missing-prop", message: `${dotted(path)} needs \`${key}\`${known[key]?.description ? `: ${known[key].description}` : ""}.` });
      }
    }
    for (const [key, v] of Object.entries(value)) {
      const next = Object.hasOwn(known, key) ? known[key] : (typeof schema.additionalProperties === "object" ? schema.additionalProperties : undefined);
      if (next) out.push(...validate(next, v, [...path, key]));
      else if (schema.additionalProperties === false) {
        const near = nearest(key, Object.keys(known));
        out.push({
          path: [...path, key], code: "unknown-prop",
          message: `\`${[...path, key].join(".")}\` does not exist here; the options are ${Object.keys(known).join(", ")}.`,
          ...(near ? { hint: `Did you mean ${near}?` } : {}),
        });
      }
    }
  }
  return out;
}

/** Reports the branch the author was writing, not every branch that failed. */
function validateUnion(branches: readonly JsonSchema[], value: unknown, path: readonly (string | number)[]): Issue[] {
  const results = branches.map((b) => ({ b, issues: validate(b, value, path) }));
  if (results.some((r) => r.issues.length === 0)) return [];
  const typed = results.filter((r) => hasType(r.b, value));
  if (typed.length === 0) {
    return [{ path, code: "wrong-type", message: `${dotted(path)} must be ${[...new Set(branches.map((b) => TYPE_LABEL[b.type ?? ""]))].join(" or ")}, not ${kindOf(value)}.` }];
  }
  const tag = (b: JsonSchema): string | undefined =>
    Object.keys(b.properties ?? {}).find((k) => b.properties?.[k]?.enum?.length === 1);
  const tagged = typed.filter(({ b }) => {
    const k = tag(b);
    return k !== undefined && b.properties?.[k]?.enum?.[0] === (value as Record<string, unknown>)[k];
  });
  const key = typed[0] && tag(typed[0].b);
  if (tagged.length === 0 && key !== undefined) {
    const options = typed.map(({ b }) => String(b.properties?.[key]?.enum?.[0]));
    const near = nearest(String((value as Record<string, unknown>)[key]), options);
    return [{ path: [...path, key], code: "not-an-option", ...(near ? { hint: "Did you mean " + near + "?" } : {}), message: `\`${[...path, key].join(".")}\` must be one of ${options.join(", ")}.` }];
  }
  return [...(tagged.length > 0 ? tagged : typed)].sort((a, b) => a.issues.length - b.issues.length)[0]?.issues ?? [];
}

/** Attribute text (`{open width=3}`) to the type the schema asks for. */
export function coerce(schema: JsonSchema | undefined, text: string): unknown {
  if (schema?.type === "number" || schema?.type === "integer") return text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
  if (schema?.type === "boolean") return text === "" || text === "true" ? true : text === "false" ? false : text;
  if (schema?.type === "array") return text.split(/[\s,]+/u).filter(Boolean);
  return text;
}

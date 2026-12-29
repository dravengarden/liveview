// The props of a component as JSON Schema, written directly. The library ships
// no schema package, and what is exported is exactly what is written here.

import type { JsonSchema } from "./contract.domain.ts";

interface Limits { readonly min?: number; readonly max?: number; readonly description?: string }
type Fields = Readonly<Record<string, JsonSchema>>;

export const text = (description: string, max = 200): JsonSchema => ({ type: "string", description, minLength: 1, maxLength: max });
export const number = (description?: string): JsonSchema => ({ type: "number", ...(description ? { description } : {}) });
export const flag = (description?: string): JsonSchema => ({ type: "boolean", ...(description ? { description } : {}) });
export const oneOf = (values: readonly string[], description?: string): JsonSchema => ({ type: "string", enum: values, ...(description ? { description } : {}) });
export const list = (items: JsonSchema, { min, max, description }: Limits = {}): JsonSchema => ({
  type: "array", items, ...(description ? { description } : {}), ...(min === undefined ? {} : { minItems: min }), ...(max === undefined ? {} : { maxItems: max }),
});
export const either = (...anyOf: readonly JsonSchema[]): JsonSchema => ({ anyOf });
/** Any names, one kind of value. */
export const names = (value: JsonSchema): JsonSchema => ({ type: "object", additionalProperties: value });
/** A closed object: the props it must have, then those it may have. */
export const object = (required: Fields, optional: Fields = {}, description?: string): JsonSchema => ({
  type: "object", ...(description ? { description } : {}), properties: { ...required, ...optional },
  ...(Object.keys(required).length > 0 ? { required: Object.keys(required) } : {}), additionalProperties: false,
});

import type { Json } from "../../contract/component.domain.ts";

interface Item { readonly label: string; readonly value: string; readonly digits?: number; readonly unit?: string }
export interface Results { readonly items: readonly Item[]; readonly bound?: Readonly<Record<string, unknown>> }

export function input(props: Json): Results {
  // SAFETY: the catalog checks items and adds the bindings.
  return props as unknown as Results;
}
export function format(item: Item, value: unknown, empty: string): string {
  if (typeof value !== "number" || !(Math.abs(value) <= 1e15)) return empty;
  const number = item.digits === undefined ? String(value) : value.toFixed(item.digits);
  const unit = item.unit ?? "";
  return number + (unit && !/^[%×]/.test(unit) ? " " : "") + unit;
}

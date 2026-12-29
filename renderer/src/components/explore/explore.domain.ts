import type { ControlSpec, Lang, StateSpec } from "../../catalog/contract.domain.ts";
import type { Json } from "../../contract/component.domain.ts";

export const words = {
  en: { reset: "Reset", on: "On", off: "Off", unavailable: "Not available", controls: "Adjust values" },
  zh: { reset: "复位", on: "开", off: "关", unavailable: "暂无结果", controls: "调整参数" },
};
export function stateOf(props: Json): StateSpec {
  // SAFETY: read validated the state fence before attaching it to this scope.
  return (props as unknown as { state?: StateSpec }).state ?? {};
}
export function shown(spec: ControlSpec, value: unknown, lang: Lang) {
  if (spec.kind === "toggle") return value ? words[lang].on : words[lang].off;
  return String(value) + (spec.kind === "slider" && spec.unit ? " " + spec.unit : "");
}
export const language = (tag: string): Lang => /^zh(?:-|$)/i.test(tag) ? "zh" : "en";

import { WidgetView, type WidgetViewProps } from "../src/components/viewers/interactive-view/widgets.view.tsx";

// A native thumb can move immediately while the old plot is reconciling.
// Keep the signal's original type, including numeric option values.
export function Control({ widget, onAction }: WidgetViewProps) {
  const set = (value: unknown) => onAction({ type: "set", signal: widget.signal, value });
  if (widget.type === "slider" || widget.type === "rangeSlider") {
    const values = widget.type === "slider" ? [widget.value] : widget.value;
    return <>{values.map((value, i) => (
      <label key={i}>
        {widget.label} {values.length === 2 ? i ? "≤" : "≥" : ""} <output>{value}</output>
        <input type="range" min={widget.min} max={widget.max} step={widget.step}
          defaultValue={value} ref={node => { if (node && node.valueAsNumber !== value) node.valueAsNumber = value; }}
          onInput={event => {
            const next = event.currentTarget.valueAsNumber;
            if (widget.type === "slider") set(next);
            else {
              const [lo, hi] = widget.value;
              set(i ? [lo, Math.max(lo, next)] : [Math.min(hi, next), hi]);
            }
          }} />
      </label>
    ))}</>;
  }
  if (widget.type === "segmented" || widget.type === "radioGroup" || widget.type === "select") {
    return <label>{widget.label}
      <select defaultValue={widget.chosen} ref={node => { if (node) node.value = widget.chosen; }}
        onInput={event => set(widget.options[event.currentTarget.selectedIndex]?.value)}>
        {widget.choices.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
    </label>;
  }
  return <WidgetView widget={widget} onAction={onAction} />;
}

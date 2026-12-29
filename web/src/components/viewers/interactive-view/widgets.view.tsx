// One MUI control per widget variant; the exhaustive `never` default makes a
// new, unhandled variant a compile error.
//
// Mobile-first: every control is full-width, tap targets stay ≥44px (the app
// theme floors coarse-pointer controls; we avoid size="small" on inputs), and
// nothing relies on hover.

import type { ReactNode } from "react";
import {
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  FormGroup,
  IconButton,
  MenuItem,
  Radio,
  RadioGroup,
  Select,
  Slider,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { Add as AddIcon, Remove as RemoveIcon } from "@mui/icons-material";
import type { InteractiveAction } from "liveview-renderer/expression";
import type { WidgetValue } from "./resolve.domain.ts";

export interface WidgetViewProps {
  readonly widget: WidgetValue;
  readonly onAction: (action: InteractiveAction) => void;
}

/** A labelled, full-width control wrapper. */
function Field({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <Box sx={{ width: "100%" }}>
      {label ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.5 }}>
          {label}
        </Typography>
      ) : null}
      {children}
    </Box>
  );
}

export function WidgetView({ widget: w, onAction }: WidgetViewProps): ReactNode {
  const set = (value: unknown): void => onAction({ type: "set", signal: w.signal, value });
  switch (w.type) {
    case "slider":
      return (
        <Field label={w.label}>
          <Slider
            value={w.value}
            min={w.min}
            max={w.max}
            step={w.step}
            valueLabelDisplay="auto"
            onChange={(_e, next) => set(Array.isArray(next) ? next[0] : next)}
            sx={{ width: "100%" }}
          />
        </Field>
      );
    case "rangeSlider":
      return (
        <Field label={w.label}>
          <Slider
            value={[...w.value]}
            min={w.min}
            max={w.max}
            step={w.step}
            valueLabelDisplay="auto"
            onChange={(_e, next) => {
              if (Array.isArray(next)) set([next[0], next[1]]);
            }}
            sx={{ width: "100%" }}
          />
        </Field>
      );
    case "numberInput":
      return (
        <Field label={w.label}>
          <TextField
            type="number"
            value={w.text}
            fullWidth
            onChange={(e) =>
              onAction({
                type: "typeNumber",
                control: w.id,
                signal: w.signal,
                text: e.target.value,
                ...(w.bounds.min !== undefined ? { min: w.bounds.min } : {}),
                ...(w.bounds.max !== undefined ? { max: w.bounds.max } : {}),
              })}
            onBlur={() => onAction({ type: "endTyping", control: w.id })}
            slotProps={{ htmlInput: w.bounds }}
          />
        </Field>
      );
    case "stepper":
      return (
        <Field label={w.label}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <IconButton aria-label="decrement" onClick={() => set(w.decremented)} sx={{ width: 44, height: 44 }}>
              <RemoveIcon />
            </IconButton>
            <Typography variant="body1" sx={{ minWidth: 40, textAlign: "center" }}>
              {w.value}
            </Typography>
            <IconButton aria-label="increment" onClick={() => set(w.incremented)} sx={{ width: 44, height: 44 }}>
              <AddIcon />
            </IconButton>
          </Box>
        </Field>
      );
    case "toggle":
      return (
        <FormControlLabel
          sx={{ width: "100%", m: 0, justifyContent: "space-between" }}
          labelPlacement="start"
          control={<Switch checked={w.checked} onChange={(e) => set(e.target.checked)} />}
          label={w.label}
        />
      );
    case "segmented":
    case "radioGroup":
    case "select":
    case "multiSelect":
    case "checkboxGroup":
      return <Field label={w.label}><Choices widget={w} onAction={onAction} /></Field>;
    case "textInput":
      return (
        <Field label={w.label}>
          <TextField
            fullWidth
            value={w.text}
            onChange={(e) => set(e.target.value)}
            slotProps={{ htmlInput: w.maxLength === undefined ? {} : { maxLength: w.maxLength } }}
          />
        </Field>
      );
    case "datePicker":
      return (
        <Field label={w.label}>
          <TextField
            type="date"
            fullWidth
            value={w.text}
            onChange={(e) => set(e.target.value)}
            slotProps={{ htmlInput: w.bounds }}
          />
        </Field>
      );
    case "dateRange":
      return (
        <Field label={w.label}>
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
            <TextField
              type="date"
              value={w.from}
              onChange={(e) => set([e.target.value, w.to])}
              slotProps={{ htmlInput: w.bounds }}
              sx={{ flex: 1, minWidth: 130 }}
            />
            <TextField
              type="date"
              value={w.to}
              onChange={(e) => set([w.from, e.target.value])}
              slotProps={{ htmlInput: w.bounds }}
              sx={{ flex: 1, minWidth: 130 }}
            />
          </Box>
        </Field>
      );
    case "button":
      return (
        <Button
          variant="outlined"
          fullWidth
          onClick={() => onAction({ type: "reset", signals: w.resets })}
          sx={{ minHeight: 44 }}
        >
          {w.label}
        </Button>
      );
    default:
      return assertNever(w);
  }
}

/** The widgets that pick from a list of options. */
function Choices({ widget: w, onAction }: {
  widget: Extract<WidgetValue, { choices: unknown }>;
  onAction: (action: InteractiveAction) => void;
}): ReactNode {
  const pick = (keys: readonly string[], many: boolean): void =>
    onAction({ type: "pick", signal: w.signal, options: w.options, keys, many });
  switch (w.type) {
    case "segmented":
      return (
        <ToggleButtonGroup
          exclusive
          fullWidth
          value={w.chosen}
          onChange={(_e, key: string | null) => {
            if (key !== null) pick([key], false);
          }}
        >
          {w.choices.map((c) => <ToggleButton key={c.key} value={c.key}>{c.label}</ToggleButton>)}
        </ToggleButtonGroup>
      );
    case "radioGroup":
      return (
        <RadioGroup value={w.chosen} onChange={(_e, key) => pick([key], false)}>
          {w.choices.map((c) => (
            <FormControlLabel key={c.key} value={c.key} control={<Radio />} label={c.label} />
          ))}
        </RadioGroup>
      );
    case "select":
      return (
        <Select fullWidth value={w.chosen} onChange={(e) => pick([e.target.value], false)}>
          {w.choices.map((c) => <MenuItem key={c.key} value={c.key}>{c.label}</MenuItem>)}
        </Select>
      );
    case "multiSelect":
      return (
        <Select
          multiple
          fullWidth
          value={[...w.chosen]}
          renderValue={() => w.chosenLabel}
          onChange={(e) =>
            pick(typeof e.target.value === "string" ? e.target.value.split(",") : e.target.value, true)}
        >
          {w.choices.map((c) => <MenuItem key={c.key} value={c.key}>{c.label}</MenuItem>)}
        </Select>
      );
    case "checkboxGroup":
      return (
        <FormGroup>
          {w.choices.map((c) => (
            <FormControlLabel
              key={c.key}
              control={
                <Checkbox
                  checked={w.chosen.includes(c.key)}
                  onChange={(e) => {
                    const others = w.chosen.filter((k) => k !== c.key);
                    // Checked again: keep its place; newly checked: append.
                    pick(e.target.checked ? [...new Set([...w.chosen, c.key])] : others, true);
                  }}
                />
              }
              label={c.label}
            />
          ))}
        </FormGroup>
      );
    default:
      return assertNever(w);
  }
}

function assertNever(x: never): never {
  throw new Error(`unhandled widget: ${JSON.stringify(x)}`);
}

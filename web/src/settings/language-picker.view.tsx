import { ToggleButton, ToggleButtonGroup } from "@mui/material";
import type { ReactNode } from "react";
import type { Language } from "@/locales/registry.domain";

export interface LanguagePickerViewProps {
  readonly languages: readonly { readonly id: Language; readonly label: string }[];
  readonly value: Language;
  readonly onChange: (language: Language) => void;
}

export function LanguagePickerView(
  { languages, value, onChange }: LanguagePickerViewProps,
): ReactNode {
  return (
    <ToggleButtonGroup
      size="small"
      exclusive
      value={value}
      onChange={(_, language: Language | null) => {
        // null: the active button was tapped again.
        if (language) onChange(language);
      }}
    >
      {languages.map(({ id, label }) => (
        <ToggleButton key={id} value={id}>{label}</ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

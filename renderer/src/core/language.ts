import type { LanguageRegistration } from "@shikijs/core";

export interface NestedLanguage {
  readonly start: number;
  readonly end: number;
  readonly language: string;
}

export interface CodeLanguage {
  readonly name: string;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly licence: string;
  readonly grammar: () => Promise<readonly LanguageRegistration[]>;
  readonly nested?: (source: string) => readonly NestedLanguage[];
}

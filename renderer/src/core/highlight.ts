import { createHighlighterCore } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import type { CodeLanguage } from "./language.ts";

// Shiki resolves TextMate precedence. These placeholders are palette indices,
// never colours in the page. Keep each registry isolated, including its injections.
const scopes = ["comment", "keyword, storage", "string", "constant", "entity, support", "variable"];

async function compile(language: CodeLanguage) {
  return createHighlighterCore({
    warnings: false, // One cached instance per language by design.
    engine: createJavaScriptRegexEngine(),
    langs: [...await language.grammar()],
    themes: [{
      name: "doc", type: "light", colors: {},
      settings: scopes.map((scope, index) => ({ scope, settings: { foreground: `#00000${index + 1}` } })),
    }],
  });
}

// Per worker. No loadLanguage or continuation state after compilation.
// Concurrent requests for one immutable entry await the same compilation.
const compiled = new WeakMap<CodeLanguage, ReturnType<typeof compile>>();

export async function colour(language: CodeLanguage, source: string, ink: Uint8Array): Promise<void> {
  const ready = compiled.get(language) ?? compile(language);
  compiled.set(language, ready);
  const engine = await ready;
  const lines = engine.codeToTokensBase(source, {
    lang: language.name, theme: "doc", tokenizeTimeLimit: 0, tokenizeMaxLineLength: 4096,
  });
  ink.fill(0);
  for (const line of lines) {
    for (const token of line) {
      const index = Number(token.color?.slice(1));
      if (index > 0 && index <= scopes.length) ink.fill(index, token.offset, token.offset + token.content.length);
    }
  }
}

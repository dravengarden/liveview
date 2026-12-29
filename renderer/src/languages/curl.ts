import type { NestedLanguage } from "../core/language.ts";

/** Only literal curl data arguments. Shell expansions and file references stay shell. */
export function curlBodies(source: string): readonly NestedLanguage[] {
  const bodies: NestedLanguage[] = [];
  const words = /\\\n|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|[^\s'";|&\\]+|[;|&\n]|\\./g;
  let curl = false;
  let data = false;
  let first = true;
  for (const match of source.matchAll(words)) {
    const word = match[0];
    if (word === "\\\n" || (first && word === "$")) continue;
    if (/^[;|&\n]$/.test(word)) {
      first = true;
      curl = data = false;
      continue;
    }
    if (first) curl = word === "curl";
    first = false;
    if (!curl) continue;
    if (data && word.startsWith("'") && /^\s*[{[]/.test(word.slice(1))) {
      bodies.push({ language: "json", start: match.index + 1, end: match.index + word.length - 1 });
    }
    data = /^(?:-d|--json|--data(?:-raw|-binary)?)=?$/.test(word);
  }
  return bodies;
}

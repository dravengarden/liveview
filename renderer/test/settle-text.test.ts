import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalText } from "../src/core/canonical-text.domain.ts";
import { parseMarkdown } from "../src/core/parse-markdown.ts";

/** The text that a one-paragraph source shows. */
function shown(source: string): string {
  const [block, ...rest] = parseMarkdown(source).blocks;
  assert.ok(block?.kind === "paragraph" && rest.length === 0);
  return canonicalText(block.content);
}

const CASES: Readonly<Record<string, readonly (readonly [source: string, text: string])[]>> = {
  "a line break disappears only between characters of a script without spaces": [
    ["一张\n地图", "一张地图"],
    ["一张\n**地图**", "一张地图"],
    ["*一张*\n[地图](a.md)", "一张地图"],
    ["折好，\n再走", "折好，再走"],
    ["𠮷\n𠮷", "𠮷𠮷"],
    ["一张\nmap", "一张 map"],
    ["a\nmap", "a map"],
    ["用\n`north`", "用 north"],
    ["지도\n한 장", "지도 한 장"],
    ["一张\\\n地图", "一张 地图"],
  ],
  "double quotes turn towards what they enclose": [
    ['It says "you are here", twice.', "It says “you are here”, twice."],
    ['("a" and "b")', "(“a” and “b”)"],
    ['它说"你在这里"，对吗', "它说“你在这里”，对吗"],
    ['"先折好"再走', "“先折好”再走"],
    ['说：**"慢一点"**。', "说：“慢一点”。"],
    ['*"a*" b', "“a” b"],
    ['see "`x`" now', "see “x” now"],
    ['he said—"go"—and left', "he said—“go”—and left"],
  ],
  "inches stay straight unless a quotation is open": [
    ['6" of rain', '6" of rain'],
    ['"up to 6" of rain', "“up to 6” of rain"],
  ],
  "single quotes enclose, shorten and own": [
    ["it's the dogs' map", "it’s the dogs’ map"],
    ["call it 'the pump' here", "call it ‘the pump’ here"],
    ["\"say 'go' now\"", "“say ‘go’ now”"],
    ["叫它'水泵'就行", "叫它‘水泵’就行"],
    ["the '90s", "the ’90s"],
    ["'tis late", "’tis late"],
    ["`map`'s edge", "map’s edge"],
  ],
  "code, addresses and dashes stay as typed": [
    ["`a \"b\" 'c'`", "a \"b\" 'c'"],
    ["<https://example.com/'a'>", "https://example.com/'a'"],
    ["a -- b --- c...", "a -- b --- c..."],
  ],
};

for (const [name, cases] of Object.entries(CASES)) {
  test(name, () => {
    for (const [source, text] of cases) assert.equal(shown(source), text, source);
  });
}

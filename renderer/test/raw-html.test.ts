// Raw HTML, first as an author writes it and then as an attacker would.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";
import { readBlocks } from "../src/core/catalog.ts";
import { type RenderResult, render } from "../src/entry.ts";

const load = (source: string): Promise<RenderResult> => render(source, {
  lang: "en",
  // Exercise the HTML grammar independently of the default disclosure component.
  catalog: {
    containers: {}, fences: [], get: () => undefined,
    async read(tree) { return { blocks: readBlocks(tree, { block: () => assert.fail("unexpected directive") }), problems: [] }; },
  },
});

const bare = (html: string): string =>
  html.replace(/ data-(?:block|kind|line|sourcepos)="[^"]*"/g, "").replace(/ loading="lazy" decoding="async"/g, "");

/** The page of a source without problems. */
async function clean(source: string): Promise<string> {
  const result = await load(source);
  assert.deepEqual(result.problems, [], source);
  return bare(result.html);
}

const codes = ({ problems }: RenderResult): readonly string[] => problems.map(({ code }) => code);

const ELEMENTS = new Set([
  ..."p h1 h2 h3 h4 h5 h6 ul ol li blockquote hr div table thead tbody tr th td details summary figure figcaption".split(" "),
  ..."dl dt dd a strong em del code br img input abbr cite dfn ins kbd mark rp rt ruby samp small sub sup u var".split(" "),
  ..."svg g defs marker path rect circle ellipse line polyline polygon text tspan title desc".split(" "),
  ..."linearGradient radialGradient stop clipPath pattern".split(" "),
]);

/** Reads the page as a browser does, and names everything that must not be in it. */
function dangers(html: string): readonly string[] {
  const found: string[] = [];
  const visit = (node: DefaultTreeAdapterTypes.Node): void => {
    if ("tagName" in node) {
      if (!ELEMENTS.has(node.tagName)) found.push(node.tagName);
      for (const { name, value } of node.attrs) {
        if (/^(?:on|style$|srcdoc|xlink|action|formaction)/i.test(name)) found.push(`${node.tagName} ${name}`);
        // oxlint-disable-next-line no-control-regex -- browsers skip them in a scheme
        const target = value.replace(/[\u0000-\u0020]/g, "");
        if (name === "href" && /^(?!https?:|mailto:|tel:)[a-z][\w+.-]*:/i.test(target)) found.push(`href ${value}`);
        if (name === "src" && /^(?:[a-z][\w+.-]*:|\/|\\)/i.test(target)) found.push(`src ${value}`);
        if (/url\((?!#svg-\d+-)/i.test(value) && name !== "alt" && name !== "title" && name !== "aria-label") found.push(`url ${value}`);
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parseFragment(html));
  return found;
}

test("inline elements become the same units as Markdown's", async () => {
  assert.equal(
    await clean('<b>a</b> <i>b</i> <s>c</s> H<sub>2</sub>O <kbd>d</kbd> <a href="e.md">*f*</a> <code>g<b>h</b></code> <q>i</q><br>j'),
    '<p><strong>a</strong> <em>b</em> <del>c</del> H<sub>2</sub>O <kbd>d</kbd> <a href="e.md"><em>f</em></a> ' +
      "<code>gh</code> “i”<br>\nj</p>",
  );
  assert.equal(await clean('<abbr title="a &amp; b">x</abbr> <span class="y">"z"</span><!-- no -->'), '<p><abbr title="a &amp; b">x</abbr> “z”</p>');
  // The ids are those of the same text in Markdown.
  const [html, markdown] = await Promise.all([load("<p>a <b>b</b></p>"), load("a **b**")]);
  assert.equal(html.html, markdown.html);
});

test("blocks may hold Markdown, and the other way round", async () => {
  assert.equal(
    await clean("<details open>\n<summary>a <b>b</b></summary>\n\n- c\n\n</details>\n\nd"),
    '<details open=""><summary>a <strong>b</strong></summary><ul><li>c</li></ul></details>\n<p>d</p>',
  );
  assert.equal(
    await clean('<p align="center">\n  <img src="a.png" alt="b" width="20">\n</p>'),
    '<div data-align="center"><p><img src="a.png" alt="b" width="20"></p></div>',
  );
  assert.equal(
    await clean("- a\n\n  <blockquote>\n\n  ## b\n\n  </blockquote>"),
    "<ul><li><p>a</p><blockquote><h2 id=\"b\">b</h2></blockquote></li></ul>",
  );
  assert.equal(
    await clean("<ul><li>a<p>b</p></li><li>c</li></ul><dl><dt>d<dd>e</dl><ol start=3><li>f</ol>"),
    '<ul><li>a<p>b</p></li><li>c</li></ul>\n<dl><dt>d</dt><dd>e</dd></dl>\n<ol start="3"><li>f</li></ol>',
  );
  const { outline } = await load('<h2 align="center">a</h2>\n\n> ## b');
  assert.deepEqual(outline.map(({ text }) => text), ["a"]);
});

test("a table in HTML may join cells, and hold Markdown", async () => {
  assert.equal(
    bare((await load('<table><tr><th colspan="2">a</th></tr><tr><td rowspan=900>b</td><td align=right>\n\n**c**\n\n</td></tr></table>')).html),
    '<div data-table="" data-scroll="" tabindex="0" role="group" aria-label="Table"><table><thead><tr><th colspan="2">a</th></tr></thead>' +
      '<tbody><tr><td>b</td><td data-align="right"><p><strong>c</strong></p></td></tr></tbody></table></div>',
  );
});

test("a drawing is one block, also with blank lines, and keeps its shapes", async () => {
  const svg = '<svg viewBox="0 0 90 20" style="max-width:90px;font-size:9px" aria-label="a → b" class="c">\n' +
    '  <defs><marker id="m"><path d="M0 0"/></marker></defs>\n\n    <g transform="translate(1 2)">\n\n' +
    '  <line x1="0" marker-end="url(#m)" stroke="rgb(1, 2, 3)"/></g>\n  <text x="1">a &lt; *b*</text>\n</svg>';
  const { html, blocks, problems } = await load(`${svg}\n\n${svg}\n`);
  assert.deepEqual(problems, []);
  assert.deepEqual(blocks.blocks.map(({ kind, tag, text }) => [kind, tag, text]), [["image", "svg", "a → b"], ["image", "svg", "a → b"]]);
  assert.ok(html.includes('<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="a → b" viewBox="0 0 90 20" font-size="9px" width="90" height="20">'));
  assert.ok(html.includes('<marker id="svg-1-m">') && html.includes('marker-end="url(#svg-1-m)"'));
  assert.ok(html.includes('<marker id="svg-2-m">') && html.includes('marker-end="url(#svg-2-m)"'));
  assert.ok(html.includes('stroke="rgb(1, 2, 3)"') && html.includes("a &lt; *b*</text>"));
  assert.deepEqual(codes(await load("<svg viewBox='0 0 1 1'><style>a{}</style><title>t</title></svg>")), ["html-attribute"]);
  assert.deepEqual(codes(await load("<svg viewBox='0 0 1 1'><text>a<br>b</text></svg>")).filter((code) => code === "stray-html").length > 0, true);
});

test("what looks like a tag but is text stays readable, and is an error", async () => {
  const inline = await load("Vec<T> and <RefCell>x</RefCell>");
  assert.deepEqual(codes(inline), ["unknown-element", "unknown-element", "unknown-element"]);
  assert.equal(bare(inline.html), "<p>Vec<code>&lt;T&gt;</code> and <code>&lt;RefCell&gt;</code>x<code>&lt;/RefCell&gt;</code></p>");
  const block = await load("<note a='>'>\n\n*b*\n\n</note>\n");
  assert.deepEqual(codes(block), ["unknown-element"]);
  assert.equal(bare(block.html), "<p><code>&lt;note a='&gt;'&gt;</code></p>\n<p><em>b</em></p>\n<p><code>&lt;/note&gt;</code></p>");
});

test("tags that do not match are errors, and no words are lost", async () => {
  for (
    const [source, expected, text] of [
      ["a</content>\n</invoke>", ["unknown-element", "unknown-element"], "a</content></invoke>"],
      ["</div>\n\na", ["stray-html"], "a"],
      ["<div>\n\na\n\nb", ["stray-html"], "ab"],
      ["<b>a", ["stray-html"], "a"],
      ["<div><b><i>a</b>b</i></div>", [], "ab"],
      ["<table><div>a</div><tr><td>b</table>", [], "ab"],
      ["<table>\n\na\n\n<tr><td>b</td></tr></table>", [], "ab"],
      ["a <table> b", ["stray-html"], "a<table>b"],
      ["<select>\n\na\n\n</select>", ["stray-html"], "<select>a</select>"],
      ["<textarea>\n\na", ["unknown-element"], "<textarea>a"],
      ["<div><textarea>\n\na", ["stray-html"], "<div><textarea>a"],
      ["<object>\n\na\n\n</object>", ["unknown-element", "stray-html"], "<object>a</object>"],
    ] as const
  ) {
    const result = await load(source);
    const shown = result.html.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replace(/\s/g, "");
    assert.equal(shown, text, source);
    if (!source.includes("object")) assert.deepEqual(codes(result), expected, source);
    assert.deepEqual(dangers(result.html), [], source);
  }
});

const HOSTILE = [
  "<script>alert(1)</script>", "a <script>alert(1)</script>", "<SCRIPT SRC=//x.example/a.js></SCRIPT>", "<scr<script>ipt>alert(1)</script>",
  "<img src=x onerror=alert(1)>", "a <img src=x onerror=alert(1)> b", "<b onmouseover=alert(1)>a</b>", "<b/onclick=alert(1)>a</b>",
  "<details open ontoggle=alert(1)>a</details>", "<a href='javascript:alert(1)'>a</a>", "<a href=\"java&#x0A;script:alert(1)\">a</a>",
  "<a href='&#1;javascript:alert(1)'>a</a>", "<a href=data:text/html,x>a</a>", "<img alt=a src='javascript:alert(1)'>", "<img alt=a src='data:image/svg+xml,x'>",
  "<img alt=a src=//x.example/a.png>", "<img alt=a src='\\\\x.example/a.png'>", "<div style='background:url(//x.example/a)'>a</div>",
  "<p style=\"position:fixed;top:0\">a</p>", "<style>body{display:none}</style>", "<div><style>@import '//x.example/a.css';</style></div>",
  "<iframe src=//x.example></iframe>", "<object data=x.swf></object>", "<embed src=x>", "<base href=//x.example/>", "<link rel=stylesheet href=//x.example>",
  "<meta http-equiv=refresh content='0;url=//x.example'>", "<form action=//x.example><input name=a><button>b</button></form>",
  "<svg onload=alert(1)><rect/></svg>", "<svg><script>alert(1)</script></svg>", "<svg><script href=//x.example/a.js /></svg>",
  "<svg><a xlink:href='javascript:alert(1)'><text>a</text></a></svg>", "<svg><use href='//x.example/a.svg#b'/></svg>",
  "<svg><image href='//x.example/a.png'/></svg>", "<svg><foreignObject><iframe src=//x.example></iframe></foreignObject></svg>",
  "<svg><animate attributeName=href values='javascript:alert(1)'/></svg>", "<svg><set attributeName=onload to=alert(1) /></svg>",
  "<svg><rect fill='url(//x.example/a)' style='fill:u\\72l(//x.example/b);filter:url(#a)'/></svg>", "<svg><rect fill='url(#a) url(//x.example)'/></svg>",
  "<svg><style>*{fill:url(//x.example)}</style><rect/></svg>", "<svg><title><img src=x onerror=alert(1)></title><rect/></svg>",
  "<svg><title>&lt;/title>&lt;script>alert(1)&lt;/script></title></svg>", "<svg aria-label='\"><script>alert(1)</script>'><rect/></svg>",
  "<svg></p><style><a title=\"</style><img src=x onerror=alert(1)>\"></svg>", "<svg><desc><b onclick=x>a</b></desc></svg>",
  "<math><mtext><table><mglyph><style><!--</style><img title=\"--&gt;&lt;img src=x onerror=alert(1)&gt;\">",
  "<math href='javascript:alert(1)'>a</math>", "<noscript><p title=\"</noscript><img src=x onerror=alert(1)>\">", "<!--><script>alert(1)</script>-->",
  "<template><script>alert(1)</script></template>", "<xmp><script>alert(1)</script></xmp>", "<plaintext><script>alert(1)</script>",
  "<table><td><a href=x><table><td><script>alert(1)</script>", "<a href=x title='\"><script>alert(1)</script>'>a</a>", "<title><script>alert(1)</script></title>",
  "<piece-0></piece-0>", "<piece-1>\n\na\n\n</piece-1>", "<b id=__proto__ data-block=x data-kind=prose>a</b>", "<constructor>a</constructor>", "a <constructor> <toString>",
  "<select><img src=x onerror=alert(1)></select>", "<![CDATA[<script>alert(1)</script>]]>", "<?php echo '<script>'; ?>", "<!DOCTYPE html [<script>]>",
];

test("nothing hostile reaches the page", async () => {
  for (const source of HOSTILE) {
    for (const placed of [source, `x\n\n> ${source}\n>\n> y`, `| ${source.replaceAll("|", "")} |\n|---|\n`, `**${source}**`, `<div>\n${source}\n\ny`]) {
      const { html, problems } = await load(placed);
      assert.deepEqual(dangers(html), [], placed);
      assert.ok(!html.includes("data-kind=x") && !html.includes("alert(1)>\""), placed);
      // Comments, declarations and quoted words only look like an attack.
      const isAttack = /on\w+=|javascript:|<script|<iframe/i.test(source) && !/^<[!?]|&lt;|<title>|<desc>|"><script/.test(source);
      if (isAttack) {
        assert.ok(problems.some(({ level }) => level === "error"), placed);
      }
    }
  }
});

test("pieces of hostile HTML in any order stay harmless and fast", async () => {
  // A small generator with a fixed seed, so that a failure can be repeated.
  let seed = 7;
  const next = (below: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % below;
  // Only the exact markup of the generated formula may use KaTeX elements and styles.
  const formula = (await clean("$x$")).slice(3, -4);
  const parts = [...HOSTILE.flatMap((source) => source.split(/(?=<)|(?<=>)/)), "\n\n", "\n", " ", "\n> ", "\n- ", "`", "**", "| a |\n|---|\n", "$x$"];
  for (let round = 0; round < 3000; round++) {
    const source = Array.from({ length: 2 + next(14) }, () => parts[next(parts.length)] ?? "").join("");
    assert.deepEqual(dangers((await load(source)).html.replaceAll(formula, "x")), [], source);
  }
});

test("deep nesting is shown as typed instead of followed", async () => {
  for (const source of ["<div>".repeat(3000), `${"<b>".repeat(3000)}a`, `<svg>${"<g>".repeat(3000)}</svg>`, `a ${"<i>".repeat(3000)}`]) {
    const result = await load(source);
    assert.ok(codes(result).includes("stray-html"));
    assert.ok(!/<(?:div|b|g|i)>/.test(result.html));
  }
});

test("an attribute that has no effect is information, once for each element", async () => {
  const { problems, html } = await load('<div style="color:red" id="a" class="b" data-c="d">e</div>');
  assert.deepEqual(problems.map(({ level, message }) => [level, message]), [["information", "`<div>` loses `style`, `id`."]]);
  assert.equal(bare(html), "<p>e</p>");
});

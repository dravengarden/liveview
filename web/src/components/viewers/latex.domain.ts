/** Renders one TeX formula to HTML; may throw on input it cannot parse. */
export type Typeset = (tex: string, display: boolean) => string;

/** A LaTeX document as HTML: simple text commands converted, math typeset. */
export function latexHtml(content: string, typeset: Typeset): string {
  // Simple LaTeX document parsing - extract content between \begin{document} and \end{document}
  let mathContent = content;
  const docMatch = content.match(/\\begin\{document\}([\s\S]*?)\\end\{document\}/);
  if (docMatch?.[1]) {
    mathContent = docMatch[1];
  }

  // Split by display math delimiters and inline math
  const parts: { type: "text" | "display" | "inline"; content: string }[] = [];

  // Process display math: \[ \], $$ $$, \begin{equation} \end{equation}, etc.
  const displayMathRegex = /\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$|\\begin\{(equation|align|gather|multline)\*?\}([\s\S]*?)\\end\{\3\*?\}/g;
  const inlineMathRegex = /\\\(([\s\S]*?)\\\)|\$([^$\n]+?)\$/g;

  let lastIndex = 0;
  const allMatches: { index: number; length: number; content: string; type: "display" | "inline" }[] = [];

  // Find all display math
  let match;
  while ((match = displayMathRegex.exec(mathContent)) !== null) {
    const tex = match[1] ?? match[2] ?? match[4] ?? "";
    if (tex) {
      allMatches.push({
        index: match.index,
        length: match[0].length,
        content: tex,
        type: "display",
      });
    }
  }

  // Find all inline math
  while ((match = inlineMathRegex.exec(mathContent)) !== null) {
    const tex = match[1] ?? match[2] ?? "";
    if (!tex) continue;
    // Check if this overlaps with display math
    const overlaps = allMatches.some(
      (m) => match!.index >= m.index && match!.index < m.index + m.length
    );
    if (!overlaps) {
      allMatches.push({
        index: match.index,
        length: match[0].length,
        content: tex,
        type: "inline",
      });
    }
  }

  // Sort by index
  allMatches.sort((a, b) => a.index - b.index);

  // Build parts array
  for (const m of allMatches) {
    if (m.index > lastIndex) {
      parts.push({
        type: "text",
        content: mathContent.slice(lastIndex, m.index),
      });
    }
    parts.push({
      type: m.type,
      content: m.content,
    });
    lastIndex = m.index + m.length;
  }

  if (lastIndex < mathContent.length) {
    parts.push({
      type: "text",
      content: mathContent.slice(lastIndex),
    });
  }

  // Render each part
  return parts
    .map((part) => {
      if (part.type === "text") {
        // Convert simple LaTeX text commands
        return part.content
          .replace(/\\section\{([^}]+)\}/g, "<h2>$1</h2>")
          .replace(/\\subsection\{([^}]+)\}/g, "<h3>$1</h3>")
          .replace(/\\textbf\{([^}]+)\}/g, "<strong>$1</strong>")
          .replace(/\\textit\{([^}]+)\}/g, "<em>$1</em>")
          .replace(/\\\\|\n\n/g, "<br/>")
          .replace(/\\par/g, "<p></p>");
      }
      try {
        return typeset(part.content.trim(), part.type === "display");
      } catch {
        return `<span class="katex-error">${part.content}</span>`;
      }
    })
    .join("");
}

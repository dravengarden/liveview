/** Package specifiers for a host that stores the stylesheet and its files offline.
 * Keep fonts beside the stylesheet under fonts/, as KaTeX references them. */
export const mathResources = [
  "katex/dist/katex.min.css",
  ...[
    "AMS-Regular", "Caligraphic-Bold", "Caligraphic-Regular", "Fraktur-Bold", "Fraktur-Regular",
    "Main-Bold", "Main-BoldItalic", "Main-Italic", "Main-Regular", "Math-BoldItalic", "Math-Italic",
    "SansSerif-Bold", "SansSerif-Italic", "SansSerif-Regular", "Script-Regular", "Size1-Regular",
    "Size2-Regular", "Size3-Regular", "Size4-Regular", "Typewriter-Regular",
  ].flatMap((face) => ["woff2", "woff", "ttf"].map((format) => `katex/dist/fonts/KaTeX_${face}.${format}`)),
] as const;

import type { Registration } from "../../catalog/definition.ts";
import { object } from "../../catalog/schema.ts";
import { view } from "./figure.view.ts";

export default {
  entry: {
    name: "figure", version: 1, syntax: "directive", live: true, props: object({}), content: { accepts: "media", min: 1 },
    description: "An image or diagram and its caption.",
    whenToUse: "Give an image alternative text. Leave a blank line before the caption. Supply the image size with the file.",
    examples: [{ title: "A specimen", source: ":::figure\n![A pressed leaf](leaf.svg)\n\nThe central vein runs to the tip.\n:::" }],
  },
  definition: { live: true, labels: {
    en: { enlarge: "Enlarge image", close: "Close" }, zh: { enlarge: "放大图片", close: "关闭" },
  }, slotTags: { caption: "figcaption" }, view,
  describe: () => ({ text: "", spoken: "", targets: [], problems: [] }) },
} satisfies Registration;

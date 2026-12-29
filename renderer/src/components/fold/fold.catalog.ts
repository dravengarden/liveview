import { titled } from "../../catalog/definition.ts";
import { flag, object, text } from "../../catalog/schema.ts";
import { view } from "./fold.view.ts";

export default titled({
  name: "fold", version: 1, live: false, syntax: "directive", label: "title",
  description: "Put optional detail behind a native disclosure.",
  whenToUse: "Give a proof or a longer example. Keep essential steps and warnings visible.",
  props: object({ title: text("what is inside", 120) }, { open: flag("starts open") }),
  content: { accepts: "markdown", min: 1 },
  examples: [{ title: "A proof", source: ":::fold Why the result is even {open}\nEach term has a matching partner.\n:::" }],
}, view);

// Directory-import barrel: lets a consumer `import { … } from "./shell"` (a
// directory) resolve here. The package's own entry is `mod.ts`; this
// re-export keeps both entry styles working — Vite/Node resolve `index.ts` when
// the staged `web/src/shell/` is imported as a directory.
export * from "./mod.ts";

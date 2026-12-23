#!/usr/bin/env bun
// Every component file under web/src names its layer (`*.view.tsx`,
// `*.connector.tsx`, `*.stories.tsx`, `*.test.tsx`). The files written before
// that rule are listed in web/unsuffixed-tsx.json, and the list only shrinks.
//
//   bun scripts/check-tsx-modules.ts            check
//   bun scripts/check-tsx-modules.ts --update   drop entries that are gone

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SUFFIXED = /\.(?:view|connector|stories|test)\.tsx$/;
const ENTRY = "main.tsx";

export function compareTsxModules(paths: readonly string[], listed: readonly string[]) {
  const unsuffixed = paths.filter((path) =>
    path.endsWith(".tsx") && !SUFFIXED.test(path) && path !== ENTRY
  );
  return {
    added: unsuffixed.filter((path) => !listed.includes(path)).sort(),
    removed: listed.filter((path) => !unsuffixed.includes(path)).sort(),
  };
}

function main(update: boolean): number {
  const web = fileURLToPath(new URL("../", import.meta.url));
  const file = `${web}unsuffixed-tsx.json`;
  const listed = JSON.parse(readFileSync(file, "utf8")) as string[];
  const paths = readdirSync(`${web}src`, { recursive: true, encoding: "utf8" });
  const { added, removed } = compareTsxModules(paths, listed);
  for (const path of added) {
    console.error(`web/src/${path}: name the layer (.view.tsx or .connector.tsx)`);
  }
  if (update && removed.length > 0) {
    const kept = listed.filter((path) => !removed.includes(path));
    writeFileSync(file, `${JSON.stringify(kept, null, 2)}\n`);
  } else {
    for (const path of removed) {
      console.error(`web/src/${path}: gone; run web/scripts/check-tsx-modules.ts --update`);
    }
  }
  const failed = added.length > 0 || (removed.length > 0 && !update);
  if (!failed) {
    console.log(`Unsuffixed components: ${listed.length - removed.length} left.`);
  }
  return failed ? 1 : 0;
}

if (import.meta.main) process.exitCode = main(process.argv.includes("--update"));

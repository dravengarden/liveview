import { test } from "bun:test";
import assert from "node:assert/strict";
import { compareTsxModules } from "./check-tsx-modules.ts";

test("a new component must name its layer and the legacy list only shrinks", () => {
  const layered = ["main.tsx", "app/a.view.tsx", "app/a.connector.tsx", "app/a.stories.tsx", "app/a.test.tsx", "app/a.ts"];
  assert.deepEqual(compareTsxModules([...layered, "App.tsx"], ["App.tsx"]), { added: [], removed: [] });
  assert.deepEqual(compareTsxModules([...layered, "app/new.tsx"], ["App.tsx"]), {
    added: ["app/new.tsx"],
    removed: ["App.tsx"],
  });
  // Migrating a listed file leaves a stale entry, which fails until removed.
  assert.deepEqual(compareTsxModules(["App.view.tsx"], ["App.tsx"]).removed, ["App.tsx"]);
});

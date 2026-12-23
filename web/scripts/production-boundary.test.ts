import { test } from "bun:test";
import assert from "node:assert/strict";
import { developmentOnlyModules } from "./production-boundary.ts";

test("the production build rejects Storybook, fixtures and Construct's development packages", () => {
  const leaked = [
    "/app/node_modules/@construct/core/dist/index.js",
    "/app/node_modules/@construct/react/dist/index.js?v=1",
    "/app/node_modules/@construct/device-catalogue/dist/index.js",
    "/app/node_modules/storybook/dist/preview-api/index.js",
    "\0/app/node_modules/@storybook/react/dist/index.js",
    "/app/node_modules/zod/index.js",
    "/app/.storybook/preview.tsx",
    "/app/src/app/connection.fixtures.ts",
    "/app/src/app/connection.stories.tsx",
    "/app/src/app/connection.canvas.ts",
  ];
  const shipped = [
    "/app/node_modules/@construct/runtime/dist/react.js",
    "/app/node_modules/effect/dist/index.js",
    "/app/src/app/connection.live.ts",
    "/app/src/components/MarkdownViewer.tsx",
  ];
  assert.deepEqual(developmentOnlyModules([...leaked, ...shipped]), leaked);
});

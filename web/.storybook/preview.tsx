// Side effect first: the environment precedes every application import.
import "./prelude.ts";

import { type ConstructParameters, fixtureAnnotation } from "@construct/core";
import { reactLifecycle } from "@construct/react";
import { CssBaseline, ThemeProvider } from "@mui/material";
import type { Decorator } from "@storybook/react";
import { definePreview } from "@storybook/react-vite";
import { application } from "../src/app-runtime.ts";
import { Chinese, English, Verbose } from "../src/i18n/i18n.fixtures.ts";
import { createReaderTheme } from "../src/settings/reader-theme.ts";
import { environment } from "./prelude.ts";
import "../src/styles/index.css";

const lifecycle = reactLifecycle(application, environment);
if (location.pathname.endsWith("/iframe.html")) {
  lifecycle.nativeDriver((error) => console.error(error));
}

const themes = { light: createReaderTheme("light"), dark: createReaderTheme("dark") };
const themed: Decorator = (Story, { globals }) => (
  <ThemeProvider theme={themes[globals["theme"] === "dark" ? "dark" : "light"]}>
    <CssBaseline />
    <Story />
  </ThemeProvider>
);

export default definePreview({
  addons: [],
  // Every Connector reads its strings from I18n, so the preview provides it.
  ...fixtureAnnotation({
    fixtureName: "english",
    fixtures: English,
    alternatives: { chinese: { layer: Chinese }, verbose: { layer: Verbose } },
    parameters: { layout: "fullscreen" },
  }),
  globalTypes: { theme: { toolbar: { items: ["light", "dark"] } } },
  initialGlobals: { theme: environment.options.theme },
  beforeAll: lifecycle.beforeAll(() => {}),
  beforeEach: lifecycle.beforeEach,
  decorators: [themed, lifecycle.decorator],
}).type<{ parameters: ConstructParameters; globals: { theme: "light" | "dark" } }>();

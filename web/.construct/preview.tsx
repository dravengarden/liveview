// Side effect first: the environment precedes every application import.
import "./prelude.ts";

import { type ConstructParameters, fixtureAnnotation } from "@construct/core";
import { reactLifecycle } from "@construct/react";
import { type Decorator, definePreview } from "@construct/react/story";
import { CssBaseline, ThemeProvider } from "@mui/material";
import { application } from "../src/app-runtime.ts";
import { Chinese, English, Verbose } from "../src/i18n/i18n.fixtures.ts";
import { createReaderTheme } from "../src/settings/reader-theme.ts";
import { environment } from "./prelude.ts";
import "../src/styles/index.css";

const lifecycle = reactLifecycle(application, environment);

const themes = { light: createReaderTheme("light"), dark: createReaderTheme("dark") };
const themed: Decorator = (Story, { globals }) => (
  <ThemeProvider theme={themes[globals["theme"] === "dark" ? "dark" : "light"]}>
    <CssBaseline />
    <Story />
  </ThemeProvider>
);

export default definePreview({
  // Every Connector reads its strings from I18n, so the preview provides it.
  ...fixtureAnnotation({
    fixtureName: "english",
    fixtures: English,
    alternatives: { chinese: { layer: Chinese }, verbose: { layer: Verbose } },
    parameters: { layout: "fullscreen" },
  }),
  initialGlobals: { theme: environment.options.theme },
  beforeAll: lifecycle.beforeAll(() => {}),
  beforeEach: lifecycle.beforeEach,
  decorators: [themed, lifecycle.decorator],
}).type<{ parameters: ConstructParameters; globals: { theme: "light" | "dark" } }>();

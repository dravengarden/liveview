import { test } from "bun:test";
import assert from "node:assert/strict";
import { Layer } from "effect";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import { devicePreferences } from "./device-preferences.ts";
import {
  DEFAULT_READING_LAYOUT,
  legacyThemeAxes,
  parseThemeMode,
  resolveTheme,
  sanitizeReadingLayout,
} from "./settings.domain.ts";
import { readingFont, readingLayout, theme, themeMode } from "./settings.model.ts";
import { DevicePreferences } from "./settings.service.ts";

test("an out-of-range stored layout snaps back to the default, axis by axis", () => {
  assert.deepEqual(sanitizeReadingLayout({ contentMaxWidth: 1000, fontScale: 1.2 }), {
    ...DEFAULT_READING_LAYOUT,
    fontScale: 1.2,
  });
});

test("theme axes resolve from legacy, unknown and system values", () => {
  assert.deepEqual(legacyThemeAxes("night"), { variant: "warm", mode: "dark" });
  assert.deepEqual(legacyThemeAxes(null), { variant: "classic", mode: "auto" });
  assert.equal(parseThemeMode("neon", "light"), "light");
  assert.equal(resolveTheme({ variant: "purple", mode: "auto" }, true), "plum");
  assert.equal(resolveTheme({ variant: "purple", mode: "light" }, true), "lavender");
});

test("stored preferences are there on the first read, in their original formats", () =>
  withDocument(async () => {
    localStorage.setItem("lv-font", "lora");
    localStorage.setItem("lv-settings", '{"contentMaxWidth":1000,"lineHeight":1.5}');
    localStorage.setItem("lv-theme", "sepia");
    const registry = seededRegistry(Layer.sync(DevicePreferences, devicePreferences));

    assert.equal(registry.get(theme), "sepia");
    assert.equal(registry.get(readingFont), "lora");
    assert.equal(registry.get(readingLayout).contentMaxWidth, DEFAULT_READING_LAYOUT.contentMaxWidth);
    assert.equal(registry.get(readingLayout).lineHeight, 1.5);

    registry.set(themeMode, "dark");
    registry.set(readingFont, "inter");
    assert.equal(registry.get(theme), "night");
    assert.equal(localStorage.getItem("lv-theme-mode"), "dark");
    assert.equal(localStorage.getItem("lv-font"), "inter");
  }));

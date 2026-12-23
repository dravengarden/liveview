import { test } from "bun:test";
import assert from "node:assert/strict";
import { RegistryContext } from "@effect/atom-react";
import { Layer } from "effect";
import { useI18n } from "@/i18n";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import { deviceLanguage } from "./device-language.ts";
import { createTranslate } from "./i18n.domain.ts";
import { i18n } from "./i18n.model.ts";
import { I18n } from "./i18n.service.ts";

test("lookup fills placeholders and falls back to English, then to the key", () => {
  const messages = { en: { a: "{n} of {total}", b: "only English" }, zh: { a: "{n}/{total}" } };
  const t = createTranslate(messages, "zh");
  assert.equal(t("a", { n: 1, total: 3 }), "1/3");
  assert.equal(t("b"), "only English");
  assert.equal(t("missing"), "missing");
});

test("useI18n and the i18n atom share one state from the first paint through a switch", () =>
  withDocument(async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    localStorage.setItem("lv-lang", "zh");
    const registry = seededRegistry(Layer.sync(I18n, deviceLanguage));
    const painted: string[] = [];
    let renders = 0;
    function Legacy() {
      const { t, setLang } = useI18n();
      renders++;
      return <button onClick={() => setLang("en")}>{t("shell.close")}</button>;
    }
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () =>
      root.render(<RegistryContext.Provider value={registry}><Legacy /></RegistryContext.Provider>)
    );
    painted.push(host.textContent ?? "");
    assert.equal(document.documentElement.lang, "zh-CN");

    // The whole switch happens inside the tap: state, document and storage.
    act(() => {
      host.querySelector("button")!.click();
      assert.equal(registry.get(i18n).lang, "en");
      assert.equal(document.documentElement.lang, "en");
      assert.equal(localStorage.getItem("lv-lang"), "en");
    });
    painted.push(host.textContent ?? "");
    assert.deepEqual(painted, ["关闭", "Close"]);
    assert.equal(renders, 2);
    await act(async () => root.unmount());
  }));

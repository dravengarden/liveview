import { test } from "bun:test";
import assert from "node:assert/strict";
import { Deferred, Effect, Layer } from "effect";
import type { SpeechCatalog, SpeechConfig } from "@/audio/voice-model.domain.ts";
import { seededRegistry } from "@/testing/registry.ts";
import { CATALOG } from "./playback.fixtures.ts";
import {
  SpeechPolicies,
  SpeechPoliciesUnavailable,
  SpeechRequestFailed,
} from "./playback.service.ts";
import { speechEditor } from "./speech-editor.model.ts";
import { type SpeechScope, withOption } from "./speech-form.domain.ts";

const target = { bookSlug: "tide", chapterPath: "tide/2.md", rendition: "audio", lang: "en" };

type Save = SpeechPolicies["Service"]["save"];
function edited(save: Save, load: SpeechPolicies["Service"]["load"] = () => Effect.succeed(CATALOG)) {
  const registry = seededRegistry(Layer.succeed(SpeechPolicies, { load, save }));
  const editor = speechEditor(target);
  const unmount = registry.mount(editor.state);
  const state = () => registry.get(editor.state);
  return {
    state,
    unmount,
    edit: (change: SpeechConfig) => {
      const [[key, value]] = Object.entries(change) as [[keyof SpeechConfig & "speed_percent", never]];
      registry.set(editor.edit, withOption(state().form, key, value));
    },
    type: (words: string) => registry.set(editor.edit, { ...state().form, words }),
    choose: (scope: SpeechScope) => registry.set(editor.chooseScope, scope),
    save: () => {
      const { catalog, scope, form } = state();
      registry.set(editor.save, { catalog: catalog!, scope, form });
    },
  };
}
const never: Save = () => Effect.die("must not be sent");

test("the form starts from the chapter, and another scope drops the edits", () => {
  const form = edited(never);
  assert.equal(form.state().scope, "chapter");
  assert.equal(form.state().form.options.speed_percent, 110);
  form.edit({ speed_percent: 150 });
  assert.equal(form.state().form.options.speed_percent, 150);
  form.choose("global");
  assert.equal(form.state().form.options.bitrate_kbps, 96);
  form.choose("chapter");
  assert.equal(form.state().form.options.speed_percent, 110);
});

test("a saved form shows what the server stored, until the next edit", () => {
  const stored: SpeechCatalog = structuredClone(CATALOG);
  stored.policies["audio"]!.rendition.chapters = { "en/2.md": { speed_percent: 125 } };
  const sent: unknown[] = [];
  const form = edited((to, scope, config) => {
    sent.push([to, scope, config]);
    return Effect.succeed(stored);
  });
  form.edit({ speed_percent: 130 });
  form.save();
  assert.deepEqual(sent, [
    [target, "chapter", { speed_percent: 130, omit_speakers: ["Mara", "Clerk"] }],
  ]);
  assert.equal(form.state().form.options.speed_percent, 125);
  assert.equal(form.state().saved, true);
  form.edit({ speed_percent: 100 });
  assert.equal(form.state().saved, false);
});

test("a malformed rule is reported without a request, and the text stays", () => {
  const form = edited(never);
  form.edit({ pronunciations: {} });
  form.type("no equals sign");
  form.save();
  assert.deepEqual(form.state().problem, { kind: "invalid-pronunciation" });
  assert.equal(form.state().form.words, "no equals sign");
  assert.equal(form.state().saved, false);
});

test("a refused save keeps the edits and can be repeated", () => {
  let refuse = true;
  const form = edited(() =>
    refuse
      ? Effect.fail(new SpeechRequestFailed({ message: "disk full" }))
      : Effect.succeed(null)
  );
  form.edit({ speed_percent: 150 });
  form.save();
  assert.deepEqual(form.state().problem, { kind: "request", message: "disk full" });
  assert.equal(form.state().form.options.speed_percent, 150);
  refuse = false;
  form.save();
  assert.equal(form.state().problem, null);
  assert.equal(form.state().saved, true);
  // The server could not be read back, so the form keeps the catalog it had.
  assert.equal(form.state().catalog, CATALOG);
});

test("a server without policies leaves the form closed", () => {
  const form = edited(never, () => Effect.fail(new SpeechPoliciesUnavailable()));
  assert.equal(form.state().catalog, null);
  assert.deepEqual(form.state().problem, { kind: "unavailable" });
});

test("a save under way is shown as saving", async () => {
  const answer = Deferred.makeUnsafe<SpeechCatalog>();
  const form = edited(() => Deferred.await(answer));
  form.save();
  assert.equal(form.state().saving, true);
  assert.equal(form.state().saved, false);
  await Effect.runPromise(Deferred.succeed(answer, CATALOG));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(form.state().saving, false);
  assert.equal(form.state().saved, true);
});

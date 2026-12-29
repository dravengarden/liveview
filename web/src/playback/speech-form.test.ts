import { test } from "bun:test";
import assert from "node:assert/strict";
import { bookAudioPlan } from "@/audio/book-plan.domain.ts";
import type { VoiceChoice } from "@/audio/voice-model.domain.ts";
import { CATALOG } from "./playback.fixtures.ts";
import { CLOSED_SHEET, openedSheet } from "./playback-sheet.domain.ts";
import { preparationStatus } from "./preparation.domain.ts";
import {
  encodeSpeechForm,
  selectableVoices,
  speechChapter,
  speechForm,
  speechPolicyRequest,
  withOption,
} from "./speech-form.domain.ts";

const target = { bookSlug: "tide", chapterPath: "tide/2.md", rendition: "audio", lang: "en" };

test("each scope shows its own overrides as text", () => {
  assert.deepEqual(speechForm(CATALOG, target, "chapter"), {
    options: { speed_percent: 110, omit_speakers: ["Mara", "Clerk"] },
    words: "",
    speakers: "Mara, Clerk",
  });
  assert.equal(speechForm(CATALOG, target, "book").words, "Mara = MAH-ra");
  assert.equal(speechForm(CATALOG, target, "global").options.bitrate_kbps, 96);
  assert.equal(speechChapter(CATALOG, target)?.id, "audio/en/2.md");
  assert.equal(speechChapter(CATALOG, { ...target, lang: "zh" }), undefined);
});

test("a chapter stored as a bare voice is a default voice", () => {
  const catalog = structuredClone(CATALOG);
  catalog.policies["audio"]!.rendition.chapters = { "en/2.md": "kokoro:af_bella" };
  assert.deepEqual(speechForm(catalog, target, "chapter").options, {
    default_voice: "kokoro:af_bella",
  });
});

test("a server with a switch for each book is not told the old setting", () => {
  const catalog = structuredClone(CATALOG);
  catalog.policies["audio"]!.book.generation = "all";
  assert.equal(speechForm(catalog, target, "book").options.generation, "all");
  catalog.audio_on = true;
  assert.equal("generation" in speechForm(catalog, target, "book").options, false);
});

test("an option is overridden or inherited, and a default voice stays available", () => {
  const form = { options: { voices: ["a"] }, words: "", speakers: "" };
  assert.deepEqual(withOption(form, "default_voice", "b").options, {
    voices: ["a", "b"],
    default_voice: "b",
  });
  assert.deepEqual(withOption(form, "default_voice", "a").options.voices, ["a"]);
  assert.deepEqual(withOption(form, "voices", undefined).options, {});
  assert.deepEqual(form.options, { voices: ["a"] });
});

test("rules and names are read only while they are overridden", () => {
  const text = { words: "API = A P I\n\n x=y=z ", speakers: "Lin, Anna，Bo\n, " };
  assert.deepEqual(encodeSpeechForm({ options: {}, ...text }), {});
  assert.deepEqual(
    encodeSpeechForm({ options: { pronunciations: {}, omit_speakers: [] }, ...text }),
    { pronunciations: { API: "A P I", x: "y=z" }, omit_speakers: ["Lin", "Anna", "Bo"] },
  );
  for (const words of ["word", "= sound", "word =  "]) {
    assert.equal(encodeSpeechForm({ options: { pronunciations: {} }, words, speakers: "" }), null);
  }
});

test("a policy is stored at exactly its scope", () => {
  const speech = { bitrate_kbps: 64 };
  const path = "/api/speech/tide";
  assert.deepEqual(speechPolicyRequest(target, "global", speech), {
    path: "/api/speech-defaults",
    body: speech,
  });
  assert.deepEqual(speechPolicyRequest(target, "book", speech), { path, body: { speech } });
  assert.deepEqual(speechPolicyRequest(target, "rendition", speech), {
    path,
    body: { speech, rendition: "audio" },
  });
  assert.deepEqual(speechPolicyRequest(target, "chapter", speech), {
    path,
    body: { speech, rendition: "audio", chapter: "en/2.md" },
  });
});

test("a chosen voice stays selectable after it was uninstalled", () => {
  assert.deepEqual(
    selectableVoices(null, undefined, { voices: ["a"], default_voice: "b" }),
    ["a", "b"],
  );
});

test("preparation yields to a known timeline, but never hides a failure", () => {
  const idle = { loading: false, voiceBusy: false, error: null, voiceError: null };
  const at = (timeline: boolean, offline = false) => ({ timeline, offline });
  const loading = { ...idle, loading: true };
  assert.equal(preparationStatus(idle, null, at(false)), null);
  assert.equal(preparationStatus(loading, null, at(true)), null);
  assert.equal(preparationStatus(loading, null, at(false))?.phase, "loading");
  const failed = { ...loading, error: "decode" };
  assert.deepEqual(preparationStatus(failed, null, at(true)), {
    phase: "failed",
    failed: true,
    hint: { kind: "text", text: "decode" },
  });
  assert.deepEqual(preparationStatus(failed, null, at(true, true))?.hint, {
    kind: "key",
    key: "audiobook.offlineUnavailable",
  });
  const queued = { phase: "queued", voice: "v", label: "V", startedAt: 0 } as const;
  assert.equal(preparationStatus(idle, queued, at(true))?.phase, "queued");
});

test("opening the sheet starts it afresh, and opening it again changes nothing", () => {
  const asking = { ...CLOSED_SHEET, open: true, confirmingStop: true };
  assert.equal(openedSheet(asking), asking);
  assert.deepEqual(openedSheet({ ...asking, open: false }), { ...CLOSED_SHEET, open: true });
});

test("a book plan keeps the whole spine but downloads only finished files", () => {
  const voice = (status: VoiceChoice["status"], audio_hash: string | null): VoiceChoice => ({
    id: "v", label: "V", status, audio_hash, marks_hash: audio_hash && "m", bytes: null,
  });
  const plan = bookAudioPlan(
    ["0", "1", "2"],
    new Map([["1", { voice: voice("ready", "h") }], ["2", { voice: voice("running", null) }]]),
    "2",
  );
  assert.deepEqual(plan, {
    paths: ["0", "1", "2"],
    jobs: [{ path: "1", hash: "h", marksHash: "m", bytes: 0, voice: "v" }],
    focus: "2",
  });
});

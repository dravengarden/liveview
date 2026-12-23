import { tracked } from "@construct/runtime";
import { Effect, Option } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import type { SpeechCatalog } from "@/audio/voice-model.domain.ts";
import { InvalidPronunciation, SpeechPolicies } from "./playback.service.ts";
import {
  EMPTY_FORM,
  encodeSpeechForm,
  type SpeechForm,
  speechForm,
  type SpeechProblem,
  type SpeechScope,
  type SpeechTarget,
} from "./speech-form.domain.ts";

export interface SpeechEditorState {
  /** Null until the policies are loaded; nothing can be edited before. */
  readonly catalog: SpeechCatalog | null;
  readonly scope: SpeechScope;
  readonly form: SpeechForm;
  readonly saving: boolean;
  /** The last save succeeded and nothing was changed since. */
  readonly saved: boolean;
  readonly problem: SpeechProblem | null;
}

/** The state of one opened settings form. Make one per form: its edits end with
 *  it, while a save it started still finishes. */
export function speechEditor(target: SpeechTarget) {
  const loaded = AppRuntime.atom(
    tracked("load speech policies", Effect.flatMap(SpeechPolicies, (s) => s.load(target))),
  );
  const scope = Atom.make<SpeechScope>("chapter");
  // Edits belong to the stored form they started from: another scope or a newer
  // catalog shows its own values.
  const edits = Atom.make<{ readonly base: SpeechForm; readonly form: SpeechForm } | null>(null);
  const changedSinceSave = Atom.make(false);

  const save = AppRuntime.fn((
    { catalog, scope, form }: Pick<SpeechEditorState, "scope" | "form"> & {
      readonly catalog: SpeechCatalog;
    },
    get,
  ) => {
    get.set(changedSinceSave, false);
    return tracked(
      "save speech policy",
      Effect.gen(function* () {
        const policies = yield* SpeechPolicies;
        const config = encodeSpeechForm(form);
        if (!config) return yield* Effect.fail(new InvalidPronunciation());
        return (yield* policies.save(target, scope, config)) ?? catalog;
      }),
    );
  });

  const catalog = Atom.make((get): SpeechCatalog | null =>
    Option.getOrNull(
      Option.orElse(AsyncResult.value(get(save)), () => AsyncResult.value(get(loaded))),
    )
  );
  const stored = Atom.make((get): SpeechForm => {
    const current = get(catalog);
    return current ? speechForm(current, target, get(scope)) : EMPTY_FORM;
  });
  const state = Atom.make((get): SpeechEditorState => {
    const base = get(stored);
    const edited = get(edits);
    const attempt = get(save);
    const failure = attempt.waiting
      ? Option.none()
      : Option.orElse(AsyncResult.error(attempt), () => AsyncResult.error(get(loaded)));
    return {
      catalog: get(catalog),
      scope: get(scope),
      form: edited?.base === base ? edited.form : base,
      saving: attempt.waiting,
      saved: AsyncResult.isSuccess(attempt) && !attempt.waiting && !get(changedSinceSave),
      problem: Option.getOrNull(Option.map(failure, (error): SpeechProblem => {
        switch (error._tag) {
          case "InvalidPronunciation":
            return { kind: "invalid-pronunciation" };
          case "SpeechPoliciesUnavailable":
            return { kind: "unavailable" };
          default:
            return { kind: "request", message: error.message };
        }
      })),
    };
  });

  return {
    state,
    save,
    edit: Atom.writable(() => undefined, (ctx, form: SpeechForm) => {
      ctx.set(edits, { base: ctx.get(stored), form });
      ctx.set(changedSinceSave, true);
    }),
    chooseScope: Atom.writable(() => undefined, (ctx, next: SpeechScope) => {
      ctx.set(scope, next);
      ctx.set(changedSinceSave, true);
    }),
  };
}

---
type: spec
status: current
description: How reader TypeScript expresses failures, parsing, dependencies, resources and time, with Effect as the default and its limits.
---

# TypeScript

How to write TypeScript in `web/src/`. The rules apply to new and touched code; they are no reason to rewrite code that works. [Web modules](web-modules.md) owns layers, state and stories, and wins where the two overlap. They also apply to the shared renderer, except what is about React and Effect: its views are plain functions that return a tree, and it has no framework. Rules for authoring its components are designed separately and are out of scope here.

The principles are partly those of [an external TypeScript standard](https://gist.github.com/dmmulroy/9c80f1f499b031aa0b6525b5d9ae25f0), written the way this reader uses Effect. Examples are checked against `effect` 4.2.1. Look APIs up in `node_modules/effect` (`AGENTS.md`, `ai-docs/`, `dist/*.d.ts`), which matches the lockfile; articles about Effect 3 do not.

## Where Effect belongs

Use Effect for work that can fail, wait, be cancelled or needs cleanup, from the Service interface to the Model. Elsewhere use plain TypeScript:

| Code | Write | Why |
|---|---|---|
| `x.domain.ts` | Plain functions and unions | Imports no package but `liveview-renderer/expression` ([req-wm0001](web-modules.md)) |
| Views and Frames | Props and callbacks | They run no Effects |
| Playback commands | Plain functions on the Service | iOS needs `play()` in the task of the tap ([req-wm0006](web-modules.md)) |
| First-paint layers | `Layer.succeed`, `Layer.sync` | Nothing may wait ([req-wm0005](web-modules.md)) |
| Clock ticks, scrolling, gestures, read-along | Stores and direct calls | They run many times a second |
| Current value of something | `ReadableStore` | A Stream has no current value |
| Synchronous rule with an expected "no" | `null`, or a union when the caller needs the reason | No runtime is involved |

A plain module behind a Service may use Promises. Its Live file, or the module itself, turns them into Effects at the Service interface.

## One example

A feature that loads bookmarks. The domain type is plain:

```ts
// bookmarks.domain.ts
export interface Bookmark {
  readonly path: string;
  readonly label: string | null;
}
```

The Service declares what can go wrong:

```ts
// bookmarks.service.ts
import { Context, Data, type Effect } from "effect";
import type { Bookmark } from "./bookmarks.domain.ts";

/** The bookmarks could not be read; the reader may try again. */
export class BookmarksUnavailable extends Data.TaggedError("BookmarksUnavailable")<{
  readonly cause: unknown;
}> {}

export class Bookmarks extends Context.Service<Bookmarks, {
  readonly load: (slug: string) => Effect.Effect<readonly Bookmark[], BookmarksUnavailable>;
}>()("liveview/Bookmarks") {}
```

A plain module does the work and parses the answer. The Live file only wraps it: `Layer.succeed(Bookmarks, { load: loadBookmarks })`.

```ts
// load-bookmarks.ts
import { Effect, Schema } from "effect";
import { contentFetch } from "@/native-sync.ts";
import type { Bookmark } from "./bookmarks.domain.ts";
import { BookmarksUnavailable } from "./bookmarks.service.ts";

const decodeBookmarks = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({
  path: Schema.String,
  label: Schema.NullOr(Schema.String),
})));

export function loadBookmarks(
  slug: string,
): Effect.Effect<readonly Bookmark[], BookmarksUnavailable> {
  return Effect.tryPromise(async (): Promise<unknown> => {
    const response = await contentFetch(`/api/bookmarks/${encodeURIComponent(slug)}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }).pipe(
    Effect.flatMap(decodeBookmarks),
    Effect.mapError((cause) => new BookmarksUnavailable({ cause })),
  );
}
```

## Failures

- **An expected failure is a tagged error in the error channel.** Expected means offline, refused, malformed or unsupported. Name it after what the caller can do about it, and keep the union exact; there is no general `AppError`.
- **Use `Data.TaggedError`.** `Schema.TaggedError` is for errors that are themselves encoded or decoded, which the reader has none of.
- **Keep `cause: unknown`** when wrapping something thrown. Add `message` only if it is text meant for the reader.
- **`Effect.promise` and `Effect.sync` promise not to fail.** Use `tryPromise` or `try` for anything that may reject or throw.
- **A defect is a bug.** Throw it, or use `Effect.die`: a missing engine, an impossible branch. Do not catch it to turn it into a tagged error or a default. Where a UI handles a failed result, a cause without a typed error must not look like success or like an empty message.
- **Swallow a failure only with the reason in the `catch`**, as in "keep the last status during an outage".

## Parsing at the boundary

JSON from the server, a socket, the native host or storage is `unknown` until parsed. `await response.json() as T` is not parsing, and neither is assigning the `any` it returns to a typed variable.

- **Parse with Schema** in the plain module that receives the data, never in a domain module. Give the function the domain type as its return type, so that the compiler compares the two. Use `decodeUnknownEffect` inside an Effect and `decodeUnknownOption` in synchronous code such as a store's `deserialize`.
- **Do not export the type derived from a Schema.** The domain type is the vocabulary; map wire names such as `audio_bytes` where they are parsed.
- **Know what a Schema does with surprises.** `Schema.Struct` drops unknown keys, so keep the original when it is cached or sent back. One bad item fails a `Schema.Array`; decode items one by one where the rest is still useful.
- **Write the parser by hand** for one string or enum (`parseShelfSort`), in domain modules, and for large input read at start such as the replica manifest.
- Call it `parseX` when it returns the refined value and `isX` when it returns a boolean.

## Types

- **Alternatives are a union on `kind`**, not booleans and optional fields that can contradict each other. `_tag` is left to Effect's own types and tagged errors. Lifecycle states of a request are already an `AsyncResult`.
- **Exhaust a union** with a `switch` that has no `default`, in a function with a declared return type; a new member then fails to compile. `Match` adds nothing to that.
- **Brand a string or number only where a mix-up is plausible and costly**, such as a content hash beside a URL. The guard is plain TypeScript, so domain modules can use it, and `Schema.refine` accepts it. Do not use Effect's `Brand`, which a domain module cannot import.

```ts
import { Schema } from "effect";

declare const contentHash: unique symbol;
export type ContentHash = string & { readonly [contentHash]: true };
export const isContentHash = (value: string): value is ContentHash =>
  /^[0-9a-f]{64}$/.test(value);

// In the module that parses:
export const ContentHashSchema = Schema.String.pipe(Schema.refine(isContentHash));
```

- **No `any`.** A cast other than `as const` needs a `// SAFETY:` comment that says what the compiler cannot see. Never cast data from outside.
- **`!` is for an index or key proven a few lines above**, as in the inner loops of `librarySearch.domain.ts`. Otherwise branch.
- **A boolean argument that changes what a function does** becomes a named option: `{ fresh: true }`, not a trailing `true`.
- Fields and parameters are `readonly` unless the function's purpose is to change them.

## Dependencies and resources

- **A dependency with I/O or state is a Service**, provided by a Layer. No classes with injected constructors, and no global that a Model reaches around its Service for.
- **A plain module takes what it needs as parameters**, in the smallest shape it uses (`ChapterDeps` in `reader/chapter.ts`). A default value may name the real one.
- **What starts must stop with its scope.** Pair both in `Effect.acquireRelease`; for a start function that returns its stop function, use `watching` from `sync/watching.ts`. A Service member returns a stop function only when a React effect or ref callback must call it synchronously, such as `Article.attach`; otherwise it is a `Watch`.
- **Pushed events are a Stream** (`Stream.callback`, with the listener acquired inside it) when each one matters. When only the latest matters, use a `ReadableStore`.
- **Modules do nothing when imported**, except `main.tsx`. Constants and lookup tables are fine.
- **Secrets do not belong in the reader**: everything in the bundle and in browser storage is readable. A credential that must pass through is a `Redacted` value from the point where it is read to the request that sends it. Errors and telemetry never contain one, nor document text.

## Time and randomness

A domain function takes `now` or the random value as an argument. Inside an Effect read `Clock.currentTimeMillis` or `Random.next`, and wait with `Effect.sleep`, so that a test can control them. A plain module with timers takes `now` as a parameter.

```ts
import { Clock, Effect } from "effect";

export const isStale = (savedAt: number, now: number): boolean => now - savedAt > 60_000;

export const checkStale = (savedAt: number): Effect.Effect<boolean> =>
  Effect.map(Clock.currentTimeMillis, (now) => isStale(savedAt, now));
```

## Tests

- **Replace a Service with a Layer, never a module with a mock.** Build it with `valueFixture`, and read Models through `seededRegistry`. Plain modules get a fake as an argument.
- **Assert the outcome**: the value, the error's `_tag`, the stored state, the rendered text. Recorded calls are evidence only when the call is the outcome, such as a message to the native host.
- **Test each parser** with a valid, a malformed and an older input.
- **Move time with `TestClock`** in Effects, instead of waiting.

```ts
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

export const slept = Effect.gen(function* () {
  const waiting = yield* Effect.forkChild(Effect.as(Effect.sleep("1 minute"), "done"));
  yield* TestClock.adjust("1 minute");
  return yield* Fiber.join(waiting);
}).pipe(Effect.provide(TestClock.layer()));
```

## Files and comments

- Import from the file that owns the name. Do not add a barrel; `mod.ts` and `index.ts` files that exist may stay.
- Name a file after its subject, never `utils.ts`, `helpers.ts` or `common.ts`. Export only what another file uses.
- Comment what the name and type cannot say: an invariant, a unit, a platform limit, who owns a lifetime. JSDoc on every export is not required.
- A new Service or adapter needs no decision record. A change of contract does, in `specs/decisions/`.

## Cost of Effect modules

All of Effect is in one chunk loaded at start. Its size was 148.1 kB minified and 49.2 kB gzipped; the atom runtime already brings most of Schema. Growth of that chunk in the PWA build when the reader starts to use:

| Module | Minified | Gzipped |
|---|---|---|
| `Schema`: one struct | +0.5 kB | +0.2 kB |
| `Schema`: arrays, literals, brands, optional keys, JSON strings | +5.3 kB | +1.7 kB |
| `Effect.retry` with a `Schedule` | +1.9 kB | +0.8 kB |
| `Match` | +1.2 kB | +0.5 kB |
| `Redacted` | +0.5 kB | +0.3 kB |
| `Clock`, `Random`, `Result` | up to +0.2 kB each | up to +0.2 kB each |

Before using a module that is neither here nor in `web/src/`, such as `effect/http`, compare `dist/assets/effect-*.js` before and after. Decoding 10,000 small records took 0.6 ms warm and 22 ms the first time under Bun on a workstation, against 0.2 ms and 1.5 ms by hand; phones are slower.

## What is enforced

| Rule | Tool |
|---|---|
| Strict types, unchecked indexing, exact optional properties, complete returns | `tsc`, in `just check` |
| Layers and their imports | `construct-authoring`, in `just check` |
| Pure domain modules, no import cycles | `web/src/moduleBoundaries.test.ts`, in `just test` |
| Every Service that a story reads is provided | `just stories` |
| No `any`, no `@ts-ignore`, no empty `catch` without its reason, no `Brand` or `Schema.TaggedError` of Effect, no new `export *` barrel | `oxlint` with `web/.oxlintrc.json`, in `just check` |

Everything else on this page is guidance for the author and the reviewer. `oxlint` runs its default rules as warnings; it does not check `!`, casts or barrels that name what they export.

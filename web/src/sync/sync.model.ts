import { tracked } from "@construct/runtime";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import { serviceAtom, storeAtom } from "@/app/store-atom.ts";
import { derivedAtom } from "./derived-atom.ts";
import { syncStrip, unfinishedBooks } from "./narration.domain.ts";
import { Narration, Reachability, ReaderBuild } from "./sync.service.ts";
import { whileMounted } from "./while-mounted.ts";

/** Mount this in place of a watch that is not needed right now. */
export const nothingToWatch = Atom.make(undefined);

const narration = storeAtom("narration status", Effect.map(Narration, (s) => s.status));

/** The collapsed strip for a book, or for the shelf (null). Progress of other
 *  books does not notify a book's strip. */
export const narrationStrip = Atom.family((bookSlug: string | null) =>
  derivedAtom((get) => syncStrip(get(narration), bookSlug))
);
export const narratedBooks = derivedAtom((get) => unfinishedBooks(get(narration)));
export const prefetching = Atom.make((get) => get(narration).prefetching > 0);

/** One refresh each time the shelf or the reader appears. */
export const refreshNarration = Atom.family((_place: "shelf" | "reader") =>
  Atom.setIdleTTL(
    AppRuntime.atom(tracked("refresh narration", Effect.flatMap(Narration, (s) => s.refresh))),
    0,
  )
);
export const pollNarration = whileMounted(
  "poll narration",
  Effect.map(Narration, (s) => s.poll),
);

export const readingOffline = storeAtom(
  "reading offline",
  Effect.map(Reachability, (s) => s.offline),
);
export const networkClass = storeAtom(
  "network class",
  Effect.map(Reachability, (s) => s.network),
);

export const readerBuildId = serviceAtom("reader build", Effect.map(ReaderBuild, (s) => s.id));
// An installed iOS home-screen PWA does NOT re-navigate when reopened from the
// app switcher: it resumes the frozen in-memory page and keeps running the
// bundle it cold-started with (the service worker also caches hashed assets), so
// fixes ship but the installed app stays stale until a manual reload.
//
// So each time the app regains the foreground, probe /version; a changed build id
// raises the "new version" banner (app/connection.*). The live socket probes the
// same way on reconnect, so a deploy that restarts the server is caught both
// ways. The page is never yanked out from under the reader or listener: the
// banner waits for a tap.
export const watchForUpdates = whileMounted(
  "watch for reader updates",
  Effect.map(ReaderBuild, (s) => s.watchForUpdates),
);


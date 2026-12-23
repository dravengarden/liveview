import { tracked } from "@construct/runtime";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import { serviceAtom, storeAtom } from "@/app/store-atom.ts";
import { derivedAtom } from "./derived-atom.ts";
import { syncStrip, unfinishedBooks } from "./narration.domain.ts";
import { LiveUpdates, Narration, Reachability, ReaderBuild, SyncQueue } from "./sync.service.ts";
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

const readStoredTextPaths = Atom.setIdleTTL(
  AppRuntime.atom(
    tracked(
      "stored chapters",
      // A single failed request also reads as unreachable until the next
      // answer; only a spell that lasts dims the library, so a blip never
      // flickers it.
      Effect.delay(Effect.flatMap(Reachability, (s) => s.storedTextPaths), "1500 millis"),
    ),
  ),
  0,
);
/** The replica paths of downloaded text chapters. Mount it only while offline:
 *  nothing new arrives then, so one read per offline spell is enough. `null`
 *  also means "cannot tell", which callers treat as available. */
export const storedTextPaths = Atom.setIdleTTL(
  Atom.make((get) => {
    const paths = get(readStoredTextPaths);
    return AsyncResult.isSuccess(paths) ? paths.value : null;
  }),
  0,
);

export const liveUpdates = serviceAtom("live updates", LiveUpdates);

export const readerBuildId = serviceAtom("reader build", Effect.map(ReaderBuild, (s) => s.id));
export const watchForUpdates = whileMounted(
  "watch for reader updates",
  Effect.map(ReaderBuild, (s) => s.watchForUpdates),
);

export const waitingWrites = storeAtom("waiting writes", Effect.map(SyncQueue, (s) => s.waiting));
export const deliverWrites = AppRuntime.fn((_: void) =>
  tracked("deliver writes", Effect.flatMap(SyncQueue, (s) => s.flush))
);

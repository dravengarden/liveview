import { Context, Data, type Effect } from "effect";
import type { ReadableStore, Store } from "@/_store/store.domain.ts";
import type { LibraryOperation, UserLibrary } from "@/libraryOrganization.domain.ts";
import type { Book, BookProgress } from "@/types/content.domain.ts";
import type { ShelfGroup, ShelfSort } from "./shelf.domain.ts";

/** The catalog on the shelf and what is known about each title, by slug. */
export class Shelf extends Context.Service<Shelf, {
  readonly books: ReadableStore<Book[]>;
  /** False while nobody knows yet what books there are. */
  readonly loaded: ReadableStore<boolean>;
  readonly progress: ReadableStore<Record<string, BookProgress>>;
  /** Titles whose narration is being generated. */
  readonly generating: ReadableStore<ReadonlySet<string>>;
  /** Offline: titles with nothing downloaded. Undefined online. */
  readonly unavailableOffline: ReadableStore<ReadonlySet<string> | undefined>;
}>()("liveview/Shelf") {}

/** How this device orders and groups the shelf. Not synced to the server. */
export class ShelfPreferences extends Context.Service<ShelfPreferences, {
  readonly sort: Store<ShelfSort>;
  readonly group: Store<ShelfGroup>;
  readonly collapsedGroups: Store<ReadonlySet<string>>;
}>()("liveview/ShelfPreferences") {}

/** The server did not accept a change; the last acknowledged folders stand. */
export class OrganizationRejected extends Data.TaggedError("OrganizationRejected")<{
  /** Why, in words for the reader. */
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** The reader's own folders. Reads come from the replica when offline; a
 *  change needs a revision acknowledged by the server. */
export class UserOrganization extends Context.Service<UserOrganization, {
  /** Null until the folders were first loaded. Refreshed while observed. */
  readonly library: ReadableStore<UserLibrary | null>;
  /** Whether the last change made here can still be undone. */
  readonly canUndo: ReadableStore<boolean>;
  readonly change: (
    operations: readonly LibraryOperation[],
  ) => Effect.Effect<void, OrganizationRejected>;
  readonly undo: Effect.Effect<void, OrganizationRejected>;
}>()("liveview/UserOrganization") {}

export type LibraryServices = Shelf | ShelfPreferences | UserOrganization;

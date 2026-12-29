import { Context, Data, type Effect } from "effect";
import type { ReadableStore, Store } from "@/_store/store.domain.ts";
import type { AudioPreloadStrategy } from "@/audio/preload.domain";
import type { FileType, TreeNode } from "@/types/content.domain";
import type {
  BrowserStorage,
  DownloadCapabilities,
  DownloadProgress,
  NetworkClass,
} from "./downloads.domain.ts";
import type { SyncStatus } from "./narration.domain.ts";
import type { Watch } from "./watching.ts";

/** Audio the server is generating for the library. */
export class Narration extends Context.Service<Narration, {
  readonly status: ReadableStore<SyncStatus>;
  readonly refresh: Effect.Effect<void>;
  /** Refresh every few seconds while the page is visible. */
  readonly poll: Watch;
}>()("liveview/Narration") {}

/** The browser kept its right to evict the downloads. */
export class StorageDeclined extends Data.TaggedError("StorageDeclined") {}

/** The offline library on this device: what is stored and what may be. The
 *  replica downloads on its own; nothing here has to stay mounted for that.
 *  Writing a preference applies it at once. */
export class Downloads extends Context.Service<Downloads, {
  readonly capabilities: ReadableStore<DownloadCapabilities>;
  readonly progress: ReadableStore<DownloadProgress>;
  /** Measure `progress` repeatedly, for as long as someone looks at it. */
  readonly watch: Watch;
  readonly capGb: Store<number>;
  readonly wifiOnly: Store<boolean>;
  readonly strategy: Store<AudioPreloadStrategy>;
  /** Whether a browser may download the library; the shell always does. */
  readonly browserDownloads: Store<boolean>;
  readonly browserStorage: ReadableStore<BrowserStorage>;
  /** Try what failed again now, without its waits. */
  readonly retry: Effect.Effect<void>;
  /** Delete the audio that only this device still has. */
  readonly removeKeptAudio: Effect.Effect<void>;
  readonly inspectBrowserStorage: Effect.Effect<void>;
  readonly keepBrowserStorage: Effect.Effect<void, StorageDeclined>;
}>()("liveview/Downloads") {}

/** Which content can be reached right now. */
export class Reachability extends Context.Service<Reachability, {
  /** Reads cannot reach the server; only downloaded content opens. */
  readonly offline: ReadableStore<boolean>;
  readonly network: ReadableStore<NetworkClass>;
  /** While offline: the replica paths of the text chapters stored on this
   *  device. Null online, and while the replica cannot tell, which readers treat
   *  as available. */
  readonly downloadedText: ReadableStore<ReadonlySet<string> | null>;
}>()("liveview/Reachability") {}

export interface LiveUpdateHandlers {
  readonly onContentUpdate: (
    path: string,
    lang: string,
    fileType: FileType,
    content: string,
  ) => void;
  readonly onTreeUpdate: (tree: TreeNode[]) => void;
}

/** The server's push channel. */
export class LiveUpdates extends Context.Service<LiveUpdates, {
  /** Connect, and stay connected until the returned function is called. */
  readonly open: (handlers: LiveUpdateHandlers) => () => void;
}>()("liveview/LiveUpdates") {}

/** The web build this page runs. A newer one is offered by `Connection`. */
export class ReaderBuild extends Context.Service<ReaderBuild, {
  /** Content hash of the running bundle, or "dev". */
  readonly id: string;
  /** Look for a newer build whenever the page returns to the foreground. */
  readonly watchForUpdates: Watch;
}>()("liveview/ReaderBuild") {}

export type SyncServices =
  | Downloads
  | LiveUpdates
  | Narration
  | Reachability
  | ReaderBuild;

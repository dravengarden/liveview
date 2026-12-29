// What the server pushes over the live WebSocket, parsed. The shapes are those of
// `WsMessage` in src/shared.rs.

import { Result, Schema } from "effect";
import { isListAt } from "@/replica/body-check.ts";
import type { ChapterReady } from "@/syncStore.ts";
import type { FileType, TreeNode } from "@/types/content.domain";
import type { WsMessage } from "@/types/protocol.domain";

export type LiveMessage =
  | WsMessage
  /** The audio of a chapter has been made. What the server left out is "". */
  | ({ readonly type: "chapter-ready" } & ChapterReady);

export type ParsedLiveMessage =
  | { readonly kind: "message"; readonly message: LiveMessage }
  /** Of a type that this reader does not know: from a newer server. */
  | { readonly kind: "unknown" }
  | { readonly kind: "malformed"; readonly cause: unknown };

const FILE_TYPES: Readonly<Record<FileType, true>> = {
  markdown: true,
  image: true,
  pdf: true,
  html: true,
  csv: true,
  json: true,
  excalidraw: true,
  latex: true,
  typst: true,
  "interactive-view": true,
  unknown: true,
};
const isFileType = (value: string): value is FileType => Object.hasOwn(FILE_TYPES, value);

// A push may carry the whole library, and a malformed one must not replace it.
// Checked as far as the shelf and the reader depend on it, like the same list
// when it is fetched.
const isTree = (value: unknown): value is TreeNode[] => isListAt("/api/tree", value);

const Omittable = Schema.optionalKey(Schema.NullOr(Schema.String));

const decodeMessage = Schema.decodeUnknownResult(Schema.Union([
  Schema.Struct({
    type: Schema.Literal("chapter-ready"),
    book: Omittable,
    rendition: Omittable,
    lang: Omittable,
    path: Omittable,
  }),
  Schema.Struct({
    type: Schema.Literal("ContentUpdate"),
    path: Schema.String,
    lang: Schema.String,
    file_type: Schema.String,
    content: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("TreeUpdate"), tree: Schema.declare(isTree) }),
  Schema.Struct({
    type: Schema.Literal("SettingUpdate"),
    key: Schema.String,
    value: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("AppVersion"), version: Schema.String }),
  Schema.Struct({ type: Schema.Literal("LibraryUpdate"), revision: Schema.Number }),
]));
type Decoded = Result.Result.Success<ReturnType<typeof decodeMessage>>;

const decodeType = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.StructWithRest(
    Schema.Struct({ type: Schema.String }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  )),
);

const KNOWN: Readonly<Record<LiveMessage["type"], true>> = {
  "chapter-ready": true,
  AppVersion: true,
  ContentUpdate: true,
  LibraryUpdate: true,
  SettingUpdate: true,
  TreeUpdate: true,
};

function liveMessage(decoded: Decoded): LiveMessage {
  switch (decoded.type) {
    case "chapter-ready":
      return {
        type: "chapter-ready",
        book: decoded.book ?? "",
        rendition: decoded.rendition ?? "",
        lang: decoded.lang ?? "",
        path: decoded.path ?? "",
      };
    case "ContentUpdate": {
      const { file_type } = decoded;
      // A type of a newer server is one that this reader cannot show.
      return { ...decoded, file_type: isFileType(file_type) ? file_type : "unknown" };
    }
    case "TreeUpdate":
    case "SettingUpdate":
    case "AppVersion":
    case "LibraryUpdate":
      return decoded;
  }
}

/** Parse one frame of the live socket. */
export function parseLiveMessage(frame: unknown): ParsedLiveMessage {
  const named = decodeType(frame);
  if (Result.isFailure(named)) return { kind: "malformed", cause: named.failure };
  if (!Object.hasOwn(KNOWN, named.success.type)) return { kind: "unknown" };
  const decoded = decodeMessage(named.success);
  return Result.isFailure(decoded)
    ? { kind: "malformed", cause: decoded.failure }
    : { kind: "message", message: liveMessage(decoded.success) };
}

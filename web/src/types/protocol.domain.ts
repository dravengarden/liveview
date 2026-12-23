// Messages the server pushes over the reader WebSocket.

import type { FileType, TreeNode } from "./content.domain";

export type WsMessage =
  | {
    type: "ContentUpdate";
    path: string;
    lang: string;
    file_type: FileType;
    content: string;
  }
  | { type: "TreeUpdate"; tree: TreeNode[] }
  | { type: "SettingUpdate"; key: string; value: string }
  // Server push of the current app-bundle version (sent on WS connect). The
  // native shell reacts by running the OTA check; the web/PWA ignores it.
  | { type: "AppVersion"; version: string }
  // The user's library organization advanced; connected clients refetch it.
  | { type: "LibraryUpdate"; revision: number };

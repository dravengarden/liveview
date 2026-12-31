export type Access = "Public" | "Session" | "QueuedWrite" | "Socket" | "Ingest" | "Shell" | "Machine";
type Route = readonly [string, Access, string];
export const routes: Route[] = [
  ["/api/books", "Session", "GET"],
  ["/api/library", "Session", "GET POST"],
  ["/api/cover", "Session", "GET"],
  ["/api/backdrop", "Session", "GET"],
  ["/api/card-backdrop", "Session", "GET"],
  ["/api/artwork", "Session", "GET"],
  ["/api/tree", "Session", "GET"],
  ["/api/contents/{slug}", "Session", "GET"],
  ["/api/file", "Session", "GET"],
  ["/api/raw", "Session", "GET"],
  ["/api/spoken", "Session", "GET"],
  ["/api/units", "Session", "GET"],
  ["/api/audio", "Session", "GET"],
  ["/api/marks", "Session", "GET"],
  ["/api/speech/{slug}", "Session", "GET PUT"],
  ["/api/audio/{slug}", "Session", "PUT"],
  ["/api/speech", "Session", "POST"],
  ["/api/speech-defaults", "Session", "GET PUT"],
  ["/api/progress", "QueuedWrite", "GET PUT"],
  ["/api/progress/recent", "Session", "GET"],
  ["/api/settings", "QueuedWrite", "GET PUT"],
  ["/api/tasks", "Session", "GET"],
  ["/api/speech-preparation", "Session", "GET PUT"],
  ["/api/blob/{hash}", "Session", "GET"],
  ["/api/pack", "Session", "GET"],
  ["/api/pack/{slug}", "Session", "GET"],
  ["/api/manifest/{slug}", "Session", "GET"],
  ["/api/root", "Session", "GET"],
  ["/api/dag", "Session", "GET"],
  ["/api/sizes", "Session", "GET"],
  ["/api/version", "Public", "GET"],
  ["/api/ingest", "Ingest", "POST"],
  ["/ws", "Socket", "GET"],
  ["/auth/session", "Public", "GET"],
  ["/auth/start", "Public", "GET"],
  ["/auth/callback", "Public", "GET"],
  ["/auth/app/session", "Public", "POST"],
  ["/auth/logout", "Session", "POST"],
  ["/app-dist/manifest.json", "Session", "GET"],
  ["/app-dist/{*path}", "Session", "GET"],
  ["/", "Shell", "GET"],
  ["/assets/{*path}", "Shell", "GET"],
  ["/{*path}", "Shell", "GET"],
  ["/internal/objects/{hash}", "Machine", "PUT GET"],
  ["/internal/publish", "Machine", "POST"],
  ["/internal/speech", "Machine", "POST"],
  ["/internal/backup/{table}", "Machine", "GET"],
  ["/internal/usage", "Machine", "GET PUT"],
  ["/internal/revoke", "Machine", "POST"],
];
export function match(path: string) {
  for (const route of routes) {
    const [pattern, access] = route;
    if (access === "Shell") {
      if (SHELL.includes(path)) return { route, param: path };
      continue;
    }
    if (pattern === path) return { route, param: "" };
    if (!pattern.includes("{")) continue;
    const prefix = pattern.slice(0, pattern.indexOf("{"));
    if (!path.startsWith(prefix)) continue;
    let param: string;
    try {
      param = decodeURIComponent(path.slice(prefix.length));
    } catch {
      return undefined;
    }
    if (!param || param.includes("\0")) continue;
    if (prefix === "/app-dist/" ? OTA.includes(param) : !param.includes("/")) return { route, param };
  }
  return undefined;
}

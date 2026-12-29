// The large library for a gate in another process: `bun serve.ts PORT
// [WEB BUNDLE]`. It is told what to publish at /gate/….

import { startLibraryServer } from "./server.ts";

console.log(startLibraryServer(process.argv[3] ?? "/nonexistent", Number(process.argv[2])).origin);

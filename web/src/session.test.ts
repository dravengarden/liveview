import { afterEach, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { noteServerResponse, resetServerReachability, serverReachability } from "./serverReachability.ts";
import { unfinishedSignIn } from "./session.domain.ts";
import {
  checkSession,
  installSessionFetch,
  resetSession,
  sessionFetch,
  sessionState,
  signIn,
  signInWithHost,
  signOut,
  startSession,
  whenLibraryOpens,
} from "./session.ts";
import {
  sessionHeaders,
  sessionSocketProtocols,
  sessionToken,
  setSessionToken,
} from "./session-token.ts";
import { withDocument } from "./testing/dom.ts";

const SERVER = "https://reader.example";
const TOKEN = "ABCdef01234567-_" + "t".repeat(26) + "A";
const EDGE_HEADER = "x-lv-abcdef01234567-_";
const real = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = real;
  resetSession();
  resetServerReachability();
});

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function serve(handler: Handler): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push(url);
    return handler(url, init);
  }) as unknown as typeof fetch;
  return asked;
}

const session = (signedIn: boolean, endsAt: number | null = null): Response =>
  Response.json({ signed_in: signedIn, ends_at: endsAt, public_origin: SERVER });

test("only the chosen server, over a private route, sees the app's token", () => {
  setSessionToken(TOKEN, SERVER);
  assert.deepEqual(sessionHeaders(`${SERVER}/api/books`), {
    Authorization: `Bearer ${TOKEN}`,
    [EDGE_HEADER]: "1",
  });
  for (
    const url of [
      "https://other.example/api/books",
      "https://reader.example.evil.example/api/books",
      "https://reader.example:8443/api/books",
      "http://reader.example/api/books",
      "/api/books",
      "lvsync://localhost/origins",
    ]
  ) assert.equal(sessionHeaders(url), undefined, url);
  assert.deepEqual(sessionSocketProtocols("wss://reader.example/ws"), [
    "liveview.v1",
    `lv-session.${TOKEN}`,
  ]);
  assert.deepEqual(sessionSocketProtocols("ws://reader.example/ws"), []);
  setSessionToken(TOKEN, "http://192.0.2.7:4160");
  assert.equal(sessionHeaders("http://192.0.2.7:4160/api/books"), undefined);
});

test("requests carry the token beside their own headers", async () => {
  const seen: Headers[] = [];
  const send = sessionFetch((_input, init) => {
    seen.push(new Headers(init?.headers));
    return Promise.resolve(new Response());
  });
  await send(`${SERVER}/api/books`);
  setSessionToken(TOKEN, SERVER);
  await send(`${SERVER}/api/books`);
  await send(`${SERVER}/app-dist/manifest.json`, { headers: { "If-None-Match": "root" } });
  await send("https://other.example/x", { headers: { "If-None-Match": "root" } });
  await send(`${SERVER}/api/books`, { headers: { Authorization: "Bearer other" } });
  assert.deepEqual(
    seen.map((h) => [h.get("If-None-Match"), h.get("Authorization"), h.get(EDGE_HEADER)]),
    [
      [null, null, null],
      [null, `Bearer ${TOKEN}`, "1"],
      ["root", `Bearer ${TOKEN}`, "1"],
      ["root", null, null],
      [null, "Bearer other", null],
    ],
  );
});

test("a server without sign-in is never asked about one", async () => {
  await withDocument(async () => {
    const asked = serve(() => new Response("{}"));
    installSessionFetch();
    await startSession();
    await fetch("/api/books");
    assert.deepEqual(asked, ["/api/books"]);
    assert.deepEqual(sessionState.get(), { status: "off" });
    Reflect.deleteProperty(globalThis, "__lvSessionFetch");
  });
});

test("background installs wait until the library opens", async () => {
  await withDocument(async () => {
    let open = false;
    let installs = 0;
    serve((url) =>
      url === "/auth/session"
        ? session(open)
        : new Response(null, { status: open || url === "/api/version" ? 200 : 403 })
    );
    installSessionFetch();
    try {
      whenLibraryOpens(() => installs++);
      await fetch("/api/version");
      await fetch("/api/books");
      assert.equal(installs, 0);
      open = true;
      await fetch("/api/books");
      await fetch("/api/books");
      assert.equal(installs, 1);
      whenLibraryOpens(() => installs++);
      assert.equal(installs, 2);
    } finally {
      Reflect.deleteProperty(globalThis, "__lvSessionFetch");
    }
  });
});

test("an edge refusal checks the session and keeps queued edits", async () => {
  await withDocument(async () => {
    const queue = await import("./syncQueue.ts");
    let signedIn = true;
    const asked = serve((url) =>
      url === "/auth/session" ? session(signedIn) : new Response(null, { status: 403 })
    );
    installSessionFetch();
    try {
      await checkSession();
      assert.equal((await fetch("/api/books")).headers.has("x-liveview-auth"), false);
      assert.equal(sessionState.get().status, "signed-in");
      signedIn = false;
      queue.startSyncQueue();
      await queue.restoreQueueFromDatabase();
      queue.enqueueMutation("progress", "chapter.md", "0.5");
      queue.enqueueMutation("setting", "bookmark", "chapter.md");
      queue.enqueueMutation("setting", "audio.pos", "42");
      queue.enqueueMutation("setting", "theme", "dark");
      await queue.flushSyncQueue();
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.deepEqual(asked, [
        "/auth/session", "/api/books", "/auth/session", "/api/progress", "/auth/session",
      ]);
      assert.deepEqual(sessionState.get(), { status: "signed-out", problem: "ended" });
      assert.ok(queue.hasPendingMutation("progress", "chapter.md"));
      assert.equal(queue.pendingSettingValue("bookmark"), "chapter.md");
      assert.equal(queue.pendingSettingValue("audio.pos"), "42");
      assert.equal(queue.pendingSettingValue("theme"), "dark");
      const response = await fetch("/api/content/chapter.md");
      assert.equal(response.headers.get("x-liveview-auth"), "required");
    } finally {
      queue.closeSyncQueue();
      Reflect.deleteProperty(globalThis, "__lvSessionFetch");
    }
  });
});

test("a refusal for want of a session signs this device out, and says why", async () => {
  const refuse = sessionFetch(() =>
    Promise.resolve(new Response(null, { status: 401, headers: { "x-liveview-auth": "required" } }))
  );
  await withDocument(async () => {
    serve(() => session(false));
    await refuse("/api/books");
    assert.deepEqual(sessionState.get(), { status: "signed-out", problem: null });
    await checkSession();

    serve(() => session(true, 1_900_000_000));
    await checkSession();
    assert.deepEqual(sessionState.get(), { status: "signed-in", endsAt: 1_900_000_000_000 });

    serve(() => session(false));
    await refuse("/api/books");
    await checkSession();
    assert.deepEqual(sessionState.get(), { status: "signed-out", problem: "ended" });
  });
});

test("an unreachable server does not end a session", async () => {
  await withDocument(async () => {
    localStorage.setItem("lv.session", "in");
    serve(() => Promise.reject(new TypeError("offline")));
    await startSession();
    await checkSession();
    assert.equal(sessionState.get().status, "signed-in");
    assert.equal(await signOut({ everywhere: false }), "unreachable");
    assert.equal(sessionState.get().status, "signed-in");
  });
});

test("an answer that is not about a session changes nothing", async () => {
  serve(() => session(true));
  await checkSession();
  for (const body of [null, {}, { signed_in: "no" }, { signed_in: false, ends_at: "soon" }]) {
    serve(() => Response.json(body));
    await checkSession();
    assert.equal(sessionState.get().status, "signed-in", JSON.stringify(body));
  }
});

test("a redeemed code without a token is not a session", () =>
  inApp(
    (start) => ({
      callback: `liveview-signin://done?code=once&state=${start.searchParams.get("state")}`,
    }),
    async (kept) => {
      for (const body of [null, {}, { token: "" }, { token: 7 }]) {
        serve(() => Response.json(body));
        assert.equal(await signInWithHost(SERVER, SERVER), "unavailable");
      }
      assert.equal(kept.size, 0);
      assert.equal(sessionToken(), null);
    },
  ));

test("signing in without a connection stays on the page", async () => {
  await withDocument(async () => {
    serve(() => Promise.reject(new TypeError("offline")));
    await signIn();
    assert.deepEqual(sessionState.get(), { status: "signed-out", problem: "network" });
    assert.equal(sessionStorage.getItem("lv.signin.started"), null);
  });
});

test("a sign-in that comes back without a session was denied, cancelled or too late", () => {
  const now = 10_000_000;
  assert.equal(unfinishedSignIn("denied", now - 5_000, now), "denied");
  assert.equal(unfinishedSignIn(null, now - 5_000, now), "cancelled");
  assert.equal(unfinishedSignIn(null, now - 700_000, now), "expired");
  assert.equal(unfinishedSignIn("<script>", null, now), null);
  assert.equal(unfinishedSignIn(null, null, now), null);
});

test("a reported failure returns to the page the reader was on", async () => {
  await withDocument(async () => {
    serve(() => session(false));
    history.replaceState(null, "", "/?signin=busy");
    sessionStorage.setItem(
      "lv.signin.started",
      JSON.stringify({ at: Date.now(), path: "/book/chapter?lang=zh" }),
    );
    await startSession();
    assert.equal(location.pathname + location.search, "/book/chapter?lang=zh");
    await checkSession();
    assert.deepEqual(sessionState.get(), { status: "signed-out", problem: "busy" });
    assert.equal(sessionStorage.getItem("lv.signin.started"), null);
  });
});

test("signing out touches nothing that is stored for reading", async () => {
  await withDocument(async () => {
    localStorage.setItem("lv.syncq.v1", '[["progress:a.md",{"value":"0.5","ts":1}]]');
    localStorage.setItem("scroll:a.md", "0.5");
    const bodies: unknown[] = [];
    serve((_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ ended: 1 });
    });
    assert.equal(await signOut({ everywhere: true }), "done");
    assert.deepEqual(bodies, [{ everywhere: true }]);
    assert.deepEqual(sessionState.get(), { status: "signed-out", problem: null });
    assert.match(localStorage.getItem("lv.syncq.v1") ?? "", /a\.md/);
    assert.equal(localStorage.getItem("scroll:a.md"), "0.5");
  });
});

test("signing out everywhere with an ended session does not claim the other devices", async () => {
  await withDocument(async () => {
    const refuse = (url: string): Response =>
      url === "/auth/session"
        ? session(false)
        : new Response(null, { status: 401, headers: { "x-liveview-auth": "required" } });
    for (const everywhere of [true, false]) {
      serve(() => session(true));
      await checkSession();
      serve(refuse);
      globalThis.fetch = sessionFetch(globalThis.fetch) as typeof fetch;
      assert.equal(await signOut({ everywhere }), everywhere ? "elsewhere" : "done");
      // The refusal also asked the server, whose answer changes nothing.
      await checkSession();
      assert.deepEqual(sessionState.get(), {
        status: "signed-out",
        problem: everywhere ? "elsewhere" : null,
      });
    }
  });
});

/** What this tab sees when another tab of the browser changes the shared value. */
function otherTabWrites(known: "in" | "out"): void {
  localStorage.setItem("lv.session", known);
  dispatchEvent(new StorageEvent("storage", { key: "lv.session", newValue: known }));
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

test("a tab follows the sign-in of another tab, by asking the server", async () => {
  await withDocument(async () => {
    localStorage.setItem("lv.session", "out");
    let signedIn = false;
    const asked = serve(() => session(signedIn));
    await startSession();
    await settled();
    assert.equal(sessionState.get().status, "signed-out");

    otherTabWrites("in");
    await settled();
    assert.equal(sessionState.get().status, "signed-out", "the value alone proves nothing");

    signedIn = true;
    otherTabWrites("in");
    await settled();
    assert.equal(sessionState.get().status, "signed-in");
    const before = asked.length;
    otherTabWrites("in");
    await settled();
    assert.equal(asked.length, before, "tabs that agree are quiet");

    signedIn = false;
    otherTabWrites("out");
    await settled();
    assert.deepEqual(sessionState.get(), { status: "signed-out", problem: "ended" });
  });
});

test("an answer from before another tab signed in does not stand", async () => {
  await withDocument(async () => {
    localStorage.setItem("lv.session", "out");
    let answer = (_: Response): void => undefined;
    let first = true;
    serve(() => {
      if (!first) return session(true);
      first = false;
      return new Promise((resolve) => {
        answer = resolve;
      });
    });
    await startSession();
    await settled();
    otherTabWrites("in");
    answer(session(false));
    await settled();
    assert.equal(sessionState.get().status, "signed-in");
  });
});

test("a tab that missed the change follows when it is shown again", async () => {
  await withDocument(async () => {
    localStorage.setItem("lv.session", "out");
    serve(() => session(false));
    await startSession();
    await settled();
    serve(() => session(true));
    localStorage.setItem("lv.session", "in");
    document.dispatchEvent(new Event("visibilitychange"));
    await settled();
    assert.equal(sessionState.get().status, "signed-in");
  });
});

test("a refusal about sign-in is an answer from a live server", () => {
  noteServerResponse(new Response(null, { status: 503, headers: { "x-liveview-auth": "required" } }));
  assert.equal(serverReachability(), "reachable");
  noteServerResponse(new Response(null, { status: 503 }));
  assert.equal(serverReachability(), "unreachable");
});

/** A native app: its session handler answers `signIn` with what `browser` returns. */
async function inApp(
  browser: (start: URL) => Record<string, unknown>,
  run: (kept: Map<string, string>) => Promise<void>,
): Promise<void> {
  const scope = globalThis as { webkit?: unknown; __lvHostResolve?: (id: string, json: string) => void };
  const kept = new Map<string, string>();
  scope.webkit = {
    messageHandlers: {
      lvNativeSession: {
        postMessage: ({ kind, data }: { kind: string; data: Record<string, string> }) => {
          let answer: Record<string, unknown> = { ok: true };
          if (kind === "signIn") answer = browser(new URL(data["url"] ?? ""));
          if (kind === "store") kept.set("token", data["token"] ?? "");
          if (kind === "clear") kept.clear();
          queueMicrotask(() => scope.__lvHostResolve?.(data["id"] ?? "", JSON.stringify(answer)));
        },
      },
    },
  };
  try {
    await run(kept);
  } finally {
    delete scope.webkit;
  }
}

test("the app redeems its one-time code with the verifier of its own challenge", () => {
  let challenge = "";
  return inApp((start) => {
    assert.equal(start.origin + start.pathname, `${SERVER}/auth/start`);
    challenge = start.searchParams.get("challenge") ?? "";
    return { callback: `liveview-signin://done?code=once&state=${start.searchParams.get("state")}` };
  }, async (kept) => {
    serve((url, init) => {
      assert.equal(url, `${SERVER}/auth/app/session`);
      const { code, verifier } = JSON.parse(String(init?.body)) as Record<string, string>;
      assert.equal(code, "once");
      assert.match(verifier ?? "", /^[\w-]{43}$/);
      assert.equal(createHash("sha256").update(verifier ?? "").digest("base64url"), challenge);
      return Response.json({ token: TOKEN });
    });
    assert.equal(await signInWithHost(SERVER, SERVER), null);
    assert.equal(kept.get("token"), TOKEN);
    assert.deepEqual(sessionToken(), { token: TOKEN, origin: SERVER });
  });
});

test("every way out of the app's sign-in has its own outcome", async () => {
  const outcome = (
    answer: (state: string) => Record<string, unknown>,
    redeem: Handler = () => assert.fail("nothing to redeem"),
  ) => {
    let result: string | null = "";
    return inApp((start) => answer(start.searchParams.get("state") ?? ""), async (kept) => {
      serve(redeem);
      result = await signInWithHost(SERVER, SERVER);
      assert.equal(kept.size, 0);
      assert.equal(sessionToken(), null);
    }).then(() => result);
  };
  const callback = (query: string) => ({ callback: `liveview-signin://done?${query}` });
  assert.equal(await outcome(() => ({ cancelled: true })), "cancelled");
  assert.equal(await outcome(() => ({ error: "no window" })), "unavailable");
  assert.equal(await outcome(() => callback("error=denied")), "denied");
  assert.equal(await outcome(() => callback("error=expired")), "expired");
  assert.equal(await outcome(() => callback("error=nonsense")), "refused");
  assert.equal(await outcome(() => callback("code=once&state=another")), "refused");
  const good = (state: string) => callback(`code=once&state=${state}`);
  assert.equal(await outcome(good, () => new Response(null, { status: 400 })), "expired");
  assert.equal(await outcome(good, () => Promise.reject(new TypeError("offline"))), "network");
  assert.equal(await outcome(good, () => new Response(null, { status: 503 })), "unavailable");
});

test("an app without the handler, or without HTTPS, does not start a sign-in", async () => {
  assert.equal(await signInWithHost(SERVER, SERVER), "outdated");
  await inApp(() => assert.fail("must not open"), async () => {
    assert.equal(await signInWithHost(SERVER, "http://192.0.2.7:4160"), "insecure");
    assert.equal(await signInWithHost("http://reader.example", SERVER), "insecure");
  });
});

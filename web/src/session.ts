// Sign-in on this device. The server is the only judge of a session; this module
// keeps what it last said, so that the reader can offer to sign in and stop
// asking for what it will not get. Nothing here touches downloaded books, reading
// progress or queued writes: they outlive every session.
//
// An edge refusal may arrive before the server can add SIGN_IN_HEADER.

import { sha256 } from "@noble/hashes/sha2.js";
import { Option, Schema } from "effect";
import { memoryStore, type ReadableStore } from "./_store/store.domain.ts";
import { BUNDLED, onRemoteChange, REMOTE } from "./apiBase.ts";
import {
  clearHostSession,
  hostSessionAvailable,
  hostSignIn,
  readHostSession,
  storeHostSession,
} from "./native-session.ts";
import {
  isPrivateRoute,
  isSignInProblem,
  type SessionState,
  type SignInProblem,
  unfinishedSignIn,
} from "./session.domain.ts";
import { sessionHeaders, sessionToken, setSessionToken } from "./session-token.ts";
import { noteStaleRead, SIGN_IN_HEADER } from "./serverReachability.ts";

/** "in" or "out" once this server asked for a sign-in; absent before. */
const KNOWN_KEY = "lv.session";
/** The sign-in this tab left for: when, and the page to come back to. */
const STARTED_KEY = "lv.signin.started";
const LIMIT_MS = 15_000;

const state = memoryStore<SessionState>({ status: "off" });
export const sessionState: ReadableStore<SessionState> = state;

function storage(kind: "localStorage" | "sessionStorage"): Storage | null {
  try {
    return globalThis[kind] ?? null;
  } catch {
    return null; // private mode
  }
}

const readKnown = (): string | null => storage("localStorage")?.getItem(KNOWN_KEY) ?? null;

function remember(known: "in" | "out" | null): void {
  try {
    const store = storage("localStorage");
    if (known === null) store?.removeItem(KNOWN_KEY);
    else store?.setItem(KNOWN_KEY, known);
  } catch {
    // Quota: the next answer of the server says it again.
  }
}

function signedOut(problem: SignInProblem | null): void {
  remember("out");
  const current = state.get();
  if (current.status === "signed-out" && current.problem === problem) return;
  state.set({ status: "signed-out", problem });
}

function signedIn(endsAt: number | null): void {
  remember("in");
  const current = state.get();
  if (current.status === "signed-in" && current.endsAt === endsAt) return;
  state.set({ status: "signed-in", endsAt });
}

const server = (path: string): string => (BUNDLED ? REMOTE : "") + path;

const limited = (): RequestInit =>
  typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(LIMIT_MS) } : {};

interface Answer {
  readonly signedIn: boolean;
  readonly endsAt: number | null;
  readonly publicOrigin: string;
}

const parseSession = Schema.decodeUnknownSync(Schema.Struct({
  signed_in: Schema.Boolean,
  ends_at: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  public_origin: Schema.optionalKey(Schema.String),
}));

const parseRedeemed = Schema.decodeUnknownOption(Schema.Struct({ token: Schema.NonEmptyString }));

/** What the server says about this client: "off" without sign-in, null when it
 *  could not be asked. */
async function askServer(): Promise<Answer | "off" | null> {
  try {
    const response = await fetch(server("/auth/session"), { cache: "no-store", ...limited() });
    if (response.status === 404) return "off";
    if (!response.ok) return null;
    // A server older than sign-in answers with the page itself.
    if (!response.headers.get("content-type")?.includes("json")) return "off";
    const body = parseSession(await response.json());
    return {
      signedIn: body.signed_in,
      endsAt: typeof body.ends_at === "number" ? body.ends_at * 1000 : null,
      publicOrigin: body.public_origin ?? "",
    };
  } catch {
    return null;
  }
}

/** Show what the server said. `problem` explains a missing session. */
function show(answer: Answer | "off", problem: SignInProblem | null): void {
  if (answer === "off") {
    remember(null);
    state.set({ status: "off" });
  } else if (answer.signedIn) {
    signedIn(answer.endsAt);
  } else {
    // Only the token that was refused: a Keychain that could not be read yet, on a
    // device that was not unlocked, may hold a good one.
    if (sessionToken() !== null) clearHostSession();
    setSessionToken(null);
    signedOut(problem);
  }
}

let checking: Promise<void> | null = null;

/** Ask the server whether the session still holds. Shares one request. */
export function checkSession(): Promise<void> {
  checking ??= (async () => {
    const answer = await askServer();
    checking = null;
    const before = state.get();
    // A sign-in in progress reports its own outcome.
    if (answer === null || before.status === "signing-in") return;
    show(
      answer,
      before.status === "signed-in"
        ? "ended"
        : before.status === "signed-out"
        ? before.problem
        : null,
    );
  })();
  return checking;
}

/** Another tab of this browser shares the cookie and changes what is known. Its word
 *  only says when to ask: the server answers for this tab too. Tabs that agree write
 *  nothing, so they do not wake each other again. */
function followOtherTabs(known: string | null): void {
  const { status } = state.get();
  if (status === "signing-in") return;
  // A request under way may have been answered before the change.
  if (checking !== null) return void checking.then(checkSession);
  const own = status === "signed-in" ? "in" : status === "signed-out" ? "out" : null;
  if (known !== own) void checkSession();
}

/** The server refused a request for want of a session. */
export function noteSessionRequired(): void {
  // What was refused is missing here: catch up when the live socket opens.
  noteStaleRead();
  const { status } = state.get();
  if (status === "signing-in" || status === "signed-out") return;
  signedOut(status === "signed-in" ? "ended" : null);
  // The answer may be older than a session that began meanwhile.
  void checkSession();
}

/** Give every request to the server the session, and learn from the answers. The
 *  innermost layer of `fetch`: install it before anything else wraps or calls it. */
export function installSessionFetch(): void {
  const scope = globalThis as { fetch: typeof fetch; __lvSessionFetch?: boolean };
  if (scope.__lvSessionFetch) return;
  scope.__lvSessionFetch = true;
  scope.fetch = sessionFetch(scope.fetch.bind(globalThis)) as typeof fetch;
}

let libraryOpen = false;
const waiting: (() => void)[] = [];

/** Run `task` once this server has given something of the library: not for a visitor
 *  who still has to sign in. What loads in the background before that would only
 *  compete with the sign-in for the connection. */
export function whenLibraryOpens(task: () => void): void {
  if (libraryOpen) task();
  else waiting.push(task);
}

function noteLibraryOpen(url: string, response: Response): void {
  // The version is public, so it says nothing.
  if (libraryOpen || !response.ok || url.split("?")[0]!.endsWith("/api/version") || !isLibraryRequest(url)) {
    return;
  }
  libraryOpen = true;
  for (const task of waiting.splice(0)) task();
}

function isLibraryRequest(url: string): boolean {
  const origin = BUNDLED ? REMOTE : globalThis.location?.origin ?? "http://localhost";
  const target = new URL(url, origin);
  return target.origin === origin &&
    (target.pathname.startsWith("/api/") || target.pathname.startsWith("/app-dist/"));
}

export function sessionFetch(
  inner: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const credential = sessionHeaders(url);
    let sent = init;
    if (credential) {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (!headers.has("Authorization") || headers.get("Authorization") === credential.Authorization) {
        for (const [name, value] of Object.entries(credential)) headers.set(name, value);
      }
      sent = { ...init, headers };
    }
    const response = await inner(input, sent);
    noteLibraryOpen(url, response);
    if (response.headers.get(SIGN_IN_HEADER) === "required") noteSessionRequired();
    if (response.status === 403 && !response.headers.has(SIGN_IN_HEADER) && isLibraryRequest(url)) {
      // The edge cannot tell us whether the session ended. Only a confirmed
      // sign-out gets the usual refusal that pauses downloads and queued writes.
      await checkSession();
      if (state.get().status === "signed-out") {
        noteStaleRead();
        return new Response(null, { status: 403, headers: { [SIGN_IN_HEADER]: "required" } });
      }
    }
    return response;
  };
}

interface Started {
  readonly at: number;
  readonly path: string;
}

/** The sign-in this tab left for, once. */
function takeStarted(): Started | null {
  try {
    const store = storage("sessionStorage");
    const raw = store?.getItem(STARTED_KEY);
    if (!raw) return null;
    store?.removeItem(STARTED_KEY);
    const { at, path } = JSON.parse(raw) as Partial<Started>;
    return typeof at === "number" && typeof path === "string" && /^\/(?!\/)/.test(path)
      ? { at, path }
      : null;
  } catch {
    return null;
  }
}

/** The page's address, without an outcome of an earlier sign-in. */
function currentPath(): string {
  const { pathname, search, hash } = globalThis.location;
  const query = new URLSearchParams(search);
  if (!query.has("signin")) return pathname + search + hash;
  query.delete("signin");
  return pathname + (query.size > 0 ? `?${query}` : "") + hash;
}

/** Take up a sign-in that this tab left for. The server reports a failure as
 *  `/?signin=<reason>`; without one the session itself tells how it went. */
async function resumeSignIn(): Promise<boolean> {
  const reported = new URLSearchParams(globalThis.location.search).get("signin");
  const started = takeStarted();
  const problem = unfinishedSignIn(reported, started?.at ?? null, Date.now());
  if (reported !== null) {
    // Back to the page the reader was on, before anything reads the address.
    globalThis.history.replaceState(globalThis.history.state, "", started?.path ?? currentPath());
  }
  if (problem === null) return false;
  if (isSignInProblem(reported)) {
    signedOut(problem);
    void checkSession();
    return true;
  }
  state.set({ status: "signing-in" });
  const answer = await askServer();
  if (answer === null) signedOut("network");
  else show(answer, problem);
  return true;
}

/** Know the session before the first request. Waits only for the Keychain, and
 *  only in a native app that has one. */
export async function startSession(): Promise<void> {
  if (BUNDLED) {
    const known = readKnown();
    const token = hostSessionAvailable() ? await readHostSession(REMOTE) : null;
    setSessionToken(token, REMOTE);
    onRemoteChange((origin) => {
      setSessionToken(sessionToken()?.token ?? null, origin);
      void readHostSession(origin);
    });
    if (token !== null) state.set({ status: "signed-in", endsAt: null });
    else if (known !== null) state.set({ status: "signed-out", problem: null });
    if (token !== null || known !== null) void checkSession();
    return;
  }
  const known = readKnown();
  // Going back from the issuer can restore this page as it was left.
  globalThis.addEventListener("pageshow", (event) => {
    if (!(event as PageTransitionEvent).persisted) return;
    if (state.get().status === "signing-in") void resumeSignIn();
    else followOtherTabs(readKnown());
  });
  globalThis.addEventListener("storage", (event) => {
    // No key: everything was cleared.
    if (event.key === KNOWN_KEY || event.key === null) followOtherTabs(event.newValue);
  });
  // A suspended page misses events, and one without a connection could not ask.
  const catchUp = (): void => {
    if (document.visibilityState === "visible") followOtherTabs(readKnown());
  };
  document.addEventListener("visibilitychange", catchUp);
  globalThis.addEventListener("online", catchUp);
  if (known === "in") state.set({ status: "signed-in", endsAt: null });
  else if (known === "out") state.set({ status: "signed-out", problem: null });
  void resumeSignIn().then((resumed) => {
    if (!resumed && known !== null) void checkSession();
  });
}

/** Begin a sign-in. In a browser this page leaves for the issuer; in the app the
 *  system's browser session opens over it. Every outcome ends up in the state. */
export async function signIn(): Promise<void> {
  if (state.get().status === "signing-in") return;
  state.set({ status: "signing-in" });
  // Ask first: a page that leaves while the server is away is gone.
  const answer = await askServer();
  if (answer === null) return signedOut("network");
  if (answer === "off" || answer.signedIn) return show(answer, null);
  if (BUNDLED) {
    const problem = await signInWithHost(answer.publicOrigin, REMOTE);
    if (problem !== null) return signedOut(problem);
    remember("in");
    // Everything that was refused so far loads again, the update included.
    globalThis.location.reload();
    return;
  }
  const path = currentPath();
  try {
    const started: Started = { at: Date.now(), path };
    storage("sessionStorage")?.setItem(STARTED_KEY, JSON.stringify(started));
  } catch {
    // Without it, a cancelled sign-in is shown as signed out.
  }
  globalThis.location.assign(`/auth/start?return=${encodeURIComponent(path)}`);
}

const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const random = (): string => base64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));

/** The app's sign-in. The browser session hands back a code that is worth nothing
 *  without the verifier, which never leaves this page except to redeem it. */
export async function signInWithHost(
  publicOrigin: string,
  remote: string,
): Promise<SignInProblem | null> {
  if (!hostSessionAvailable()) return "outdated";
  if (!isPrivateRoute(remote) || !isPrivateRoute(publicOrigin)) return "insecure";
  const verifier = random();
  const expected = random();
  const challenge = base64url(sha256(new TextEncoder().encode(verifier)));
  const callback = await hostSignIn(
    `${publicOrigin}/auth/start?challenge=${challenge}&state=${expected}`,
  );
  if (callback === "cancelled" || callback === "unavailable") return callback;
  const outcome = new URLSearchParams(callback.split("?")[1] ?? "");
  const error = outcome.get("error");
  if (error !== null) return isSignInProblem(error) ? error : "refused";
  const code = outcome.get("code");
  if (code === null || outcome.get("state") !== expected) return "refused";
  try {
    const response = await fetch(`${remote}/auth/app/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, verifier }),
      ...limited(),
    });
    if (response.status === 400) return "expired";
    if (!response.ok) return "unavailable";
    const redeemed = parseRedeemed(await response.json());
    if (Option.isNone(redeemed)) return "unavailable";
    const { token } = redeemed.value;
    if (!await storeHostSession(token, remote)) return "unavailable";
    setSessionToken(token, remote);
    return null;
  } catch {
    return "network";
  }
}

/** End this session on the server, or every session. "unreachable": the server could
 *  not be told, and nothing changed. "elsewhere": this device is signed out, but its
 *  session was over already, so the server ended no other. Downloads and progress
 *  stay. */
export async function signOut({ everywhere }: { readonly everywhere: boolean }): Promise<
  "done" | "unreachable" | "elsewhere"
> {
  let over = false;
  try {
    const response = await fetch(server("/auth/logout"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ everywhere }),
      ...limited(),
    });
    over = response.status === 401;
    if (!response.ok && !over) return "unreachable";
  } catch {
    return "unreachable";
  }
  setSessionToken(null);
  clearHostSession();
  const result = over && everywhere ? "elsewhere" : "done";
  signedOut(result === "elsewhere" ? "elsewhere" : null);
  return result;
}

/** Test hook. */
export function resetSession(): void {
  state.set({ status: "off" });
  checking = null;
  libraryOpen = false;
  waiting.length = 0;
  setSessionToken(null, null);
}

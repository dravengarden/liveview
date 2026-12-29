// What the reader knows about its sign-in (specs/architecture/sign-in.md).

/** Why the last attempt, or the session itself, is over. */
export const SIGN_IN_PROBLEMS = [
  /** The session expired or was revoked. */
  "ended",
  /** It ended before it could end the sessions of the other devices. */
  "elsewhere",
  /** Closed or left before it was finished. */
  "cancelled",
  /** The account holder said no. */
  "denied",
  /** Finished too late, or in another browser. */
  "expired",
  /** The account may not use this library, or its answer did not check out. */
  "refused",
  /** Too many attempts in a short time. */
  "busy",
  /** The sign-in service did not answer. */
  "unavailable",
  /** The library server did not answer. */
  "network",
  /** This native app is older than sign-in. */
  "outdated",
  /** This native app reaches the server without HTTPS. */
  "insecure",
] as const;

export type SignInProblem = (typeof SIGN_IN_PROBLEMS)[number];

export type SessionState =
  /** This server has not asked for a sign-in. */
  | { readonly status: "off" }
  | { readonly status: "signed-out"; readonly problem: SignInProblem | null }
  | { readonly status: "signing-in" }
  /** `endsAt` (ms) moves on while the library is used; null before the server said. */
  | { readonly status: "signed-in"; readonly endsAt: number | null };

export function isSignInProblem(value: string | null): value is SignInProblem {
  return (SIGN_IN_PROBLEMS as readonly (string | null)[]).includes(value);
}

/** Whether the server will refuse everything but sign-in. */
export function needsSignIn({ status }: SessionState): boolean {
  return status === "signed-out" || status === "signing-in";
}

/** How long the server and the issuer keep an unfinished sign-in. */
export const SIGN_IN_LIFETIME_MS = 660_000;

/** What came of a sign-in this page left for, when it comes back signed out. */
export function unfinishedSignIn(
  reported: string | null,
  startedAt: number | null,
  now: number,
): SignInProblem | null {
  if (isSignInProblem(reported)) return reported;
  if (startedAt === null) return null;
  return now - startedAt > SIGN_IN_LIFETIME_MS ? "expired" : "cancelled";
}

/** A route that a session token may take: encrypted, or inside this device. */
export function isPrivateRoute(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" ||
      (protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(hostname));
  } catch {
    return false;
  }
}

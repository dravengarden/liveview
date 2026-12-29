import { SIGN_IN_HEADER } from "../serverReachability.ts";
import { isServerFailure, retryAfterMs, ServerResting } from "../server-gate.ts";
import { isBodyOf } from "./body-check.ts";

/** What came of asking for one body. Only `body` may be stored. */
export type BodyAnswer =
  | { readonly kind: "body"; readonly data: ArrayBuffer }
  /** The server has no such body for this device. */
  | { readonly kind: "refused" }
  /** No answer, an error, or something that is not the body. */
  | { readonly kind: "unanswered"; readonly retryAfterMs?: number }
  | { readonly kind: "sign-in" }
  /** Not sent: the server is left alone for now. */
  | { readonly kind: "resting" };

/** A stalled transfer must give its place in the queue back. */
const BODY_LIMIT_MS = 120_000;

/** Get the body of one manifest entry and check that it is that body. */
export async function fetchBody(
  item: { readonly hash: string; readonly kind: string; readonly url: string },
  url: string,
  headers?: Record<string, string>,
): Promise<BodyAnswer> {
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(BODY_LIMIT_MS),
      ...(headers ? { headers } : {}),
    });
    if (response.headers.get(SIGN_IN_HEADER) === "required") return { kind: "sign-in" };
    if (isServerFailure(response)) {
      const wait = retryAfterMs(response.headers, Date.now());
      return { kind: "unanswered", ...(wait === undefined ? {} : { retryAfterMs: wait }) };
    }
    if (!response.ok) return { kind: "refused" };
    const data = await response.arrayBuffer();
    return isBodyOf(item, data) ? { kind: "body", data } : { kind: "unanswered" };
  } catch (error) {
    return error instanceof ServerResting ? { kind: "resting" } : { kind: "unanswered" };
  }
}

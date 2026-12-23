/** `next`, unless it says the same as `prev`. Polls and derivations build a new
 *  object every time, and stores and atoms compare by reference: keeping the
 *  old one is what stops an unchanged value from waking its readers. For small
 *  JSON-like values only. */
export function keepUnchanged<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

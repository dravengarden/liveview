import { useEffect, useState } from "react";

/** `value` while open. While closed, the value it had, catching up only after
 *  a quiet `delay`: a retained but hidden sheet must not reconcile its controls
 *  on each shelf transition, yet its next opening should find them mounted. */
export function useHeldWhileClosed<T>(value: T, open: boolean, delay: number): T {
  const [held, setHeld] = useState(value);
  if (open && !Object.is(held, value)) setHeld(value);
  useEffect(() => {
    if (open || Object.is(held, value)) return undefined;
    const timer = globalThis.setTimeout(() => setHeld(value), delay);
    return () => globalThis.clearTimeout(timer);
  }, [open, held, value, delay]);
  return open ? value : held;
}

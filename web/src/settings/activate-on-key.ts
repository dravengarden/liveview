import type { KeyboardEvent } from "react";

/** Keyboard activation for pickers that are not a <button>: Enter or Space acts
 *  like a tap, matching native button and radio semantics. */
export function activateOnKey(action: () => void): (event: KeyboardEvent<HTMLElement>) => void {
  return (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    action();
  };
}

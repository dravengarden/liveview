/** Index of the last number that is not above `value`, in a sorted list; -1 if all are. */
export function lastUpTo(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sorted[middle] ?? Infinity) <= value) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Where each line of a text starts. */
export const lineStarts = (text: string): readonly number[] =>
  [0, ...Array.from(text.matchAll(/\n/g), ({ index }) => index + 1)];

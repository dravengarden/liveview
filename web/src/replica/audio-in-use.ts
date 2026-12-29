/** The recording the player has open, by hash. Whatever replaces it waits. */
let inUse: string | undefined;

export const audioInUse = (): string | undefined => inUse;

/** Whether this changed anything. */
export function noteAudioInUse(hash: string | undefined): boolean {
  if (inUse === hash) return false;
  inUse = hash;
  return true;
}

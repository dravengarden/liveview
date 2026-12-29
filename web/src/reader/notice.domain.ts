/** A transient message over the reader. */
export type Notice =
  | { readonly kind: "unmatched" }
  /** The listen button led to no chapters (they were removed after the book
   *  list loaded): say so instead of leaving a silent dead tap. */
  | { readonly kind: "noAudiobook" }
  /** The system deleted the downloads. Stays until it was read. */
  | { readonly kind: "downloadsRemoved" }
  /** Playback picked up a newer position from another device. */
  | { readonly kind: "synced"; readonly text: string };

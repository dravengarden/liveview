// A timeline is an optional companion to sound. The engine owns the transport
// and its clock even if the reader leaves, the bundle is old or binding fails.
export interface NarrationHost {
  seek(seconds: number, start: boolean): void;
  following(active: boolean): void;
  reveal(root: Element, block: string): void;
  unmatched(): void;
}

export interface NarrationFollower {
  update(seconds: number, playing: boolean, rate: number): void;
  follow(active: boolean): void;
  rebind(article: HTMLElement): void;
  destroy(): void;
}

export function isBundle(value: unknown): value is { schema: unknown; units: unknown; audio: unknown } {
  return !!value && typeof value === "object" && "schema" in value && "units" in value && "audio" in value;
}

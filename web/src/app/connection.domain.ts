// What the connection banner can report.

/** An outage, the flash after it ends, or a new reader build waiting. */
export type BannerKind = "down" | "reconnected" | "update";

export interface Banner {
  readonly kind: BannerKind;
}

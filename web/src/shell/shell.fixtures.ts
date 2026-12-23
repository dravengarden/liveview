// What the shell's stories put into its frames. The frames own no services;
// their strings come from the I18n Fixture a story picks.

/** Rows of a sheet or a navigation body. */
export const NO_ROWS: readonly string[] = [];
export const FEW_ROWS: readonly string[] = ["Tides", "Weather", "Charts"];
export const HUGE_ROWS: readonly string[] = Array.from(
  { length: 400 },
  (_, i) => `${i + 1}. A chapter whose name is long enough to need a second line on a phone`,
);

export const LONG_TITLE =
  "A title nobody shortened, about reading the tides, the weather and every chart of the coast";

const picture = (width: number, height: number, hue: number) => ({
  src: `data:image/svg+xml,${
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<rect width="100%" height="100%" fill="hsl(${hue} 60% 85%)"/>` +
        `<circle cx="50%" cy="50%" r="20%" fill="hsl(${hue} 60% 40%)"/></svg>`,
    )
  }`,
  alt: `Figure ${hue}`,
});
export const ONE_FIGURE = [picture(640, 400, 200)];
export const GALLERY = [picture(640, 400, 200), picture(400, 900, 40), picture(1600, 300, 120)];
export const HUGE_GALLERY = Array.from({ length: 250 }, (_, i) => picture(4000, 3000, i));
export const BROKEN_FIGURE = [{ src: "data:image/png;base64,broken", alt: "A figure that never loads" }];

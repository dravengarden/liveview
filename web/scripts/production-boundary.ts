// Which modules may never be part of a production bundle. Applied to every
// bundled module id by the build (see vite.config.ts).

const DEVELOPMENT_ONLY = [
  // Construct ships one production package; the others load Storybook, schemas
  // and a fake clock.
  /[\\/]node_modules[\\/]@construct[\\/](?!runtime[\\/])/,
  /[\\/]node_modules[\\/](?:@storybook|storybook|zod|happy-dom|@happy-dom|@sinonjs)[\\/]/,
  /[\\/]\.storybook[\\/]/,
  /\.(?:stories|fixtures|canvas|test)\.tsx?$/,
];

export function developmentOnlyModules(ids: Iterable<string>): string[] {
  return [...ids].filter((id) => {
    const path = id.replace(/^\0/, "").split("?")[0] ?? "";
    return DEVELOPMENT_ONLY.some((pattern) => pattern.test(path));
  });
}

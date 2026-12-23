import type { StorybookConfig } from "@storybook/react-vite";
import type { PluginOption } from "vite";

// The application build's plugins (splash, service worker, bundle guards) act
// on index.html and dist; only the single-copy resolution applies here.
async function withoutBuildPlugins(option: PluginOption): Promise<PluginOption> {
  const plugin = await option;
  if (Array.isArray(plugin)) return Promise.all(plugin.map(withoutBuildPlugins));
  if (!plugin) return plugin;
  return plugin.name.startsWith("lv-") && plugin.name !== "lv-force-singletons" ? null : plugin;
}

const config: StorybookConfig = {
  framework: "@storybook/react-vite",
  stories: ["../src/**/*.stories.tsx"],
  addons: [],
  core: { disableTelemetry: true },
  viteFinal: async (vite) => ({
    ...vite,
    plugins: await Promise.all((vite.plugins ?? []).map(withoutBuildPlugins)),
  }),
};
export default config;

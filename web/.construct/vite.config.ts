import { defineConfig, type PluginOption } from "vite";
import application from "../vite.config.ts";

// The application build's plugins (splash, service worker, bundle guards) act
// on index.html and dist; only the single-copy resolution applies here.
async function withoutBuildPlugins(option: PluginOption): Promise<PluginOption> {
  const plugin = await option;
  if (Array.isArray(plugin)) return Promise.all(plugin.map(withoutBuildPlugins));
  if (!plugin) return plugin;
  return plugin.name.startsWith("lv-") && plugin.name !== "lv-force-singletons" ? null : plugin;
}

export default defineConfig(async (env) => {
  const { plugins = [], resolve = {} } = application(env);
  return { plugins: await Promise.all(plugins.map(withoutBuildPlugins)), resolve };
});

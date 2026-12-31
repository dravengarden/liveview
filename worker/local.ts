import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import config from "./wrangler.json";
import { resolve } from "node:path";

export function local(
  bindings: Record<string, string | number | string[]> = {},
  persist?: string,
  issuer?: string,
) {
  const adapter = convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    cf: false,
    logRequests: false,
    telemetry: { enabled: false },
    unsafeInspectDurableObjects: true,
    ...(persist ? { resourcePersistencePath: resolve(persist) } : {}),
    workers: [
      {
        name: config.name,
        scriptPath: ".local/worker.js",
        modules: true,
        compatibilityDate: config.compatibility_date,
        compatibilityFlags: config.compatibility_flags,
        bindings,
        d1Databases: config.d1_databases.map((v) => v.binding),
        r2Buckets: config.r2_buckets.map((v) => v.binding),
        durableObjects: { HUB: { className: "LiveHub", useSQLite: true } },
        ratelimits: Object.fromEntries(
          config.ratelimits.map(({ name, namespace_id, simple }) => [
            name,
            { namespace_id, simple: { limit: simple.limit, period: 60 } },
          ]),
        ),
        assets: {
          routerConfig: { has_user_worker: true },
          directory: resolve(".local/assets"),
          binding: "ASSETS",
          run_worker_first: config.assets.run_worker_first,
          assetConfig: {
            html_handling: config.assets.html_handling as "none",
            not_found_handling: config.assets.not_found_handling as "404-page",
          },
        },
        ...(issuer
          ? { outboundService: "issuer" }
          : { outboundService: () => new Response(null, { status: 503 }) }),
      },
      ...(issuer
        ? [
            {
              name: "issuer",
              script: issuer,
              modules: true,
              compatibilityDate: config.compatibility_date,
              compatibilityFlags: config.compatibility_flags,
              bindings,
            },
          ]
        : []),
    ],
  });
  return new Miniflare(adapter);
}

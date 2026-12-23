import { seedTest } from "@construct/core";
import type { Layer } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { application, type AppServices } from "@/app-runtime.ts";

/** A registry like the one `main.tsx` makes, seeded with only the services a
 *  test needs. Reading any other service fails with a tagged MissingService. */
export function seededRegistry<R extends AppServices>(
  layer: Layer.Layer<R>,
): AtomRegistry.AtomRegistry {
  const registry = AtomRegistry.make({ defaultIdleTTL: 400 });
  seedTest(application, registry, layer);
  return registry;
}

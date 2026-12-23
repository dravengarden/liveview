import type { Context } from "effect";
import { persisted } from "@/_store/mod.ts";
import type { ShelfPreferences } from "./library.service.ts";
import {
  DEFAULT_SHELF_GROUP,
  DEFAULT_SHELF_SORT,
  parseCollapsedGroups,
  parseShelfGroup,
  parseShelfSort,
} from "./shelf.domain.ts";

// The enums are stored as bare strings, not JSON, and the collapsed groups as
// a JSON array of names. Keep the formats, or existing installs lose them.

/** This device's shelf preferences, read from storage before the first paint.
 *  Other tabs follow through the `storage` event. */
export const shelfPreferences = (): Context.Service.Shape<typeof ShelfPreferences> => ({
  sort: persisted("lv:shelf-sort", DEFAULT_SHELF_SORT, {
    serialize: (v) => v,
    deserialize: parseShelfSort,
  }),
  group: persisted("lv:shelf-group", DEFAULT_SHELF_GROUP, {
    serialize: (v) => v,
    deserialize: parseShelfGroup,
  }),
  collapsedGroups: persisted<ReadonlySet<string>>("lv:shelf-collapsed", new Set(), {
    serialize: (v) => JSON.stringify([...v]),
    deserialize: parseCollapsedGroups,
  }),
});

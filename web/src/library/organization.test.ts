import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { userOrganization } from "./organization.ts";

test("a refused change says why, and keeps what was thrown", async () => {
  const lost = new TypeError("connection lost");
  const organization = userOrganization({
    library: memoryStore(null),
    canUndo: memoryStore(false),
    change: () => Promise.reject(lost),
    undo: () => Promise.resolve(),
  });
  const rejected = await Effect.runPromise(Effect.flip(organization.change([])));
  assert.equal(rejected._tag, "OrganizationRejected");
  assert.equal(rejected.message, "connection lost");
  assert.equal(rejected.cause, lost);
  await Effect.runPromise(organization.undo);
});

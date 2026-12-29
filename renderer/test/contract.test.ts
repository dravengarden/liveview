import assert from "node:assert/strict";
import { test } from "node:test";
import { blockDigest, blockIds, textDigest } from "../src/contract/entry.ts";

test("a digest is stable, short and safe in a selector", () => {
  // Stored pages and recordings hold these values. They change only with CONTRACT.
  assert.equal(textDigest(""), "0wvjl67o803");
  assert.equal(blockDigest("prose", "Paper does not run out of power."), "1wii4uwcw6o");
  assert.match(textDigest("纸不会没电。"), /^[0-9a-z]{11}$/);
});

test("kind, text and formulas each change the hash", () => {
  const hashes = [
    blockDigest("prose", "x"),
    blockDigest("code", "x"),
    blockDigest("prose", "y"),
    blockDigest("prose", "x", [{ at: 0, tex: "a" }]),
    blockDigest("prose", "x", [{ at: 0, tex: "b" }]),
    blockDigest("prose", "x", [{ at: 1, tex: "a" }]),
  ];
  assert.equal(new Set(hashes).size, hashes.length);
});

test("repeated content is numbered in reading order, and the first has no number", () => {
  assert.deepEqual(blockIds(["a", "b", "a", "a"]), ["a", "b", "a.2", "a.3"]);
});

import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";
import { isBundle } from "./narration.domain.ts";
import { narrationFollower } from "./narration.ts";

const timeline = {
  schema: 1, contract: 4, audio: { durationMs: 5000 },
  units: [{
    kind: "code", block: "sample", blockHash: "abc", startMs: 1000, endMs: 5000,
    beats: [{ targets: ["line:1"], say: "First", startMs: 1000, endMs: 5000, words: [] }],
  }],
};

test("a narration follows the external clock through pause, redraw and disposal", () =>
  withDocument(async () => {
    assert.equal(isBundle([]), false);
    assert.ok(isBundle(timeline));
    const { bindPlayer } = await import("./bundle-player.ts");
    const container = document.body;
    container.innerHTML = '<article><pre data-block="sample"><span data-target="line:1">x</span></pre></article>';
    const article = container.querySelector("article")!;
    const following: boolean[] = [];
    const seeks: number[] = [];
    const player = bindPlayer(timeline, article, container, {
      following: (active) => following.push(active),
      reveal() {}, unmatched: assert.fail, seek: (seconds) => seeks.push(seconds),
    });
    player.follow(false);
    player.update(2, true, 0);
    article.querySelector("span")!.click();
    assert.deepEqual(seeks, [1]);
    assert.deepEqual(following, [false, true]);
    const next = article.cloneNode(true) as HTMLElement;
    article.replaceWith(next);
    player.rebind(next);
    player.update(3, false, 1);
    next.querySelector("span")!.click();
    assert.deepEqual(seeks, [1]);
    player.update(4, true, 0);
    next.querySelector("span")!.click();
    assert.deepEqual(seeks, [1, 1]);
    player.destroy();
    next.querySelector("span")!.click();
    assert.deepEqual(seeks, [1, 1]);
  }));

test("an incompatible timeline cannot start a follower on a paused or departed page", () =>
  withDocument(async () => {
    let failures = 0;
    const open = () => narrationFollower({ ...timeline, contract: -1 }, document.body, document.body, {
      unmatched: () => { failures++; }, following() {}, seek() {}, reveal() {},
    });
    const old = open();
    old.update(2, true, 1);
    old.destroy();
    const current = open();
    current.update(0, false, 1);
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(failures, 0);
    current.update(1, true, 1);
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(failures, 1);
    current.destroy();
  }));

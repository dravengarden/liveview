import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTRACT } from "../src/contract/blocks.domain.ts";
import { render } from "../src/entry.ts";
import { worker } from "../src/worker.ts";

test("the handshake precedes input and malformed requests do not consume the next page", async () => {
  const source = "# A\n\n![Figure](figure.svg)\n\n$x$";
  const options = { lang: "en", files: { "figure.svg": "abc" } };
  async function* input() {
    yield "{";
    yield JSON.stringify({ source, lang: "en", files: { a: 1 } });
    yield JSON.stringify({ source, ...options, catalog: {}, languages: [] });
  }
  const replies = worker(input(), "1.2.3");
  assert.deepEqual(await replies.next(), { done: false, value: JSON.stringify({ version: "1.2.3", contract: CONTRACT }) });
  for (let i = 0; i < 2; i++) {
    const reply = await replies.next();
    assert.match(String(reply.value), /^\{"error":/);
  }
  assert.equal((await replies.next()).value, JSON.stringify(await render(source, options)));
  assert.equal((await replies.next()).done, true);
});

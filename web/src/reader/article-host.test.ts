import { test } from "bun:test";
import assert from "node:assert/strict";
import { memoryStore } from "@/_store/store.domain.ts";
import { withDocument } from "@/testing/dom.ts";

test("a position that arrives just after the chapter is still restored", () =>
  withDocument(async () => {
    const { createArticleHost } = await import("./article-host.ts");
    let known: number | undefined;
    const saved: number[] = [];
    const host = createArticleHost({
      savedScroll: () => known,
      watchPosition: () => () => undefined,
      saveScroll: (_path, ratio) => void saved.push(ratio),
      openChapter: () => undefined,
      readAlong: { attach: () => () => undefined, following: memoryStore(false) },
    });
    const scroller = document.body.appendChild(document.createElement("div"));
    Object.defineProperty(scroller, "scrollHeight", { value: 5000 });
    Object.defineProperty(scroller, "clientHeight", { value: 1000 });
    const detach = host.mount({ html: "<p>text</p>", fences: [], path: "book/a.md", edition: { lang: "en", rendition: "text" }, narrated: false })(
      scroller,
    );
    assert.equal(scroller.scrollTop, 0);
    known = 0.5;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(scroller.scrollTop, 2000);
    assert.deepEqual(saved, [], "restoring is not reading");
    detach?.();
  }));

async function page(staged: boolean, share?: number, height = 5000) {
  const { createArticleHost } = await import("./article-host.ts");
  const { stageBlocks } = await import("./paint.ts");
  const el = document.body.appendChild(document.createElement("div"));
  el.innerHTML = '<a href="#end">End</a><article class="doc"></article>';
  const root = el.querySelector("article")!;
  const template = document.createElement("template");
  template.innerHTML = Array.from({ length: 70 }, (_, i) =>
    '<p data-block="b' + i + '" ' + (i === 69 ? 'id="end"' : '') + '>East</p>').join("");
  if (staged) stageBlocks(template.content);
  root.append(template.content);
  const saved: [string, number][] = [];
  const host = createArticleHost({
    savedScroll: () => share,
    watchPosition: () => () => undefined,
    saveScroll: (path, ratio) => void saved.push([path, ratio]),
    openChapter: () => undefined,
    readAlong: { attach: () => () => undefined, following: memoryStore(false) },
  });
  Object.defineProperty(el, "scrollHeight", { get: () => !root.isConnected ? 11000 : root.querySelector("[data-paint]") ? 3000 : height });
  Object.defineProperty(el, "clientHeight", { value: 1000 });
  const mount = (path: string) => host.mount({
    path, html: path, edition: { lang: "en", rendition: "text" }, fences: [], narrated: false,
    published: { hash: path, lang: "en", staged, outline: [] },
  })(el);
  Object.defineProperty(el, "onscrollend", { value: null });
  const first = root.querySelector("p")!;
  first.getBoundingClientRect = () => new DOMRect(0, -el.scrollTop, 390, 100);
  if (height < 3000) {
    let top = 0;
    Object.defineProperty(el, "scrollTop", {
      get: () => Math.min(top, el.scrollHeight - el.clientHeight),
      set: (value: number) => { top = value; },
    });
  }
  const release = host.mountDocument(root);
  const leave = mount("first");
  const detach = () => { release?.(); leave?.(); };
  return { el, root, saved, mount, detach };
}

test("a pending scroll belongs to the outgoing layout", () =>
  withDocument(async () => {
    const { el, root, saved, detach, mount } = await page(false);
    el.scrollTop = 1000;
    el.dispatchEvent(new Event("scroll"));
    detach?.();
    const next = root.cloneNode(true);
    root.replaceWith(next);
    const leave = mount("second");
    assert.deepEqual(saved, [["first", 0.25]]);
    leave?.();
  }));

test("a saved share is converted only at the final height", () =>
  withDocument(async () => {
    const { el, root, saved, detach } = await page(true, 0.5);
    const key = "lv.block:text:en:first";
    assert.equal(localStorage.getItem(key), null);
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(root.querySelector("[data-paint]"), null);
    assert.equal(el.scrollTop, 2000);
    assert.equal(JSON.parse(localStorage.getItem(key)!).offset, 2000);
    assert.deepEqual(saved, []);
    detach?.();
  }));

test("a gesture during drawing defers saving and cancels the restored share", () =>
  withDocument(async () => {
    const { el, saved, detach } = await page(true, 0.5);
    window.dispatchEvent(new Event("wheel"));
    el.scrollTop = 1400;
    el.dispatchEvent(new Event("scroll"));
    el.dispatchEvent(new Event("scrollend"));
    assert.deepEqual(saved, []);
    await new Promise((done) => setTimeout(done, 250));
    assert.deepEqual(saved, [["first", 0.35]]);
    detach?.();
  }));

test("a distant contents link jumps immediately while drawing", () =>
  withDocument(async () => {
    const { el, root, detach } = await page(true);
    const target = root.querySelector<HTMLElement>("#end")!;
    let behavior: ScrollBehavior | undefined;
    el.getBoundingClientRect = () => new DOMRect(0, 0, 390, 800);
    const top = () => 1600 + 100 * root.querySelectorAll("[data-paint]").length;
    target.getBoundingClientRect = () => new DOMRect(0, top() - el.scrollTop, 390, 100);
    target.scrollIntoView = (opts) => {
      if (typeof opts === "object") behavior = opts.behavior;
      el.scrollTop = top() - 30;
      el.dispatchEvent(new Event("scroll"));
    };
    el.querySelector("a")!.click();
    assert.equal(behavior, "instant");
    assert.equal(target.closest("[data-paint]"), null);
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(target.getBoundingClientRect().top, 30);
    detach?.();
  }));

test("legacy timings seek by published source line and leave paused text selectable", () =>
  withDocument(async () => {
    const { createReadAlong } = await import("./read-along.ts");
    const el = document.body.appendChild(document.createElement("div"));
    el.innerHTML = '<article class="doc"><p data-block="north" data-line="7">North</p></article>';
    const seeks: number[] = [];
    const reader = createReadAlong({ seekToSentence: i => { seeks.push(i); }, buzz() {} });
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(async (url: RequestInfo | URL) =>
      Response.json(String(url).includes("units")
        ? { units: [{ kind: "prose", line: 7, idx: 0, blk: 2, text: "North" }] }
        : [{ idx: 0, start_ms: 0, end_ms: 5000 }]), { preconnect: () => undefined });
    const detach = reader.attach(el);
    const play = (playing: boolean) => reader.narrate({
      path: "book/a.md", page: "new", playing, engineIdx: 0, currentTime: 1,
      nowPlaying: { bookSlug: "book", bookLabel: "", chapterPath: "book/a.md", chapterLabel: "", lang: "en", rendition: "text", cover: false },
    });
    try {
      play(true);
      await new Promise((done) => setTimeout(done, 40));
      el.querySelector("p")!.click();
      play(false);
      const selectable = el.querySelector("article")!.style.userSelect;
      el.querySelector("p")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await new Promise((done) => setTimeout(done, 480));
      assert.deepEqual({ seeks, selectable }, { seeks: [0, 0], selectable: "" });
    } finally {
      detach();
      globalThis.fetch = original;
    }
  }));

test("a shrinking placeholder can clamp the offset without a reader gesture", () =>
  withDocument(async () => {
    const { el, saved, detach } = await page(true, 0.75, 2000);
    await new Promise((done) => setTimeout(done, 100));
    assert.deepEqual(saved, []);
    assert.equal(el.scrollTop, 750);
    detach();
  }));

for (const view of ["legacy", "published", "staged"]) for (const timing of ["late", "never"]) {
  test(`read-along keeps the narrated chapter across a loading gap to ${view} with ${timing} marks`, () =>
    withDocument(async () => {
      const { createReadAlong } = await import("./read-along.ts");
      const el = document.body.appendChild(document.createElement("div"));
      const { stageBlocks, paintChapter } = await import("./paint.ts");
      el.innerHTML = '<article class="markdown-body"><p>Lake</p></article>';
      const incoming = document.createElement("article");
      incoming.className = view === "legacy" ? "markdown-body" : "doc";
      const template = document.createElement("template");
      template.innerHTML = '<p data-block="bay" data-line="1">Bay</p>' + "<p>Wave</p>".repeat(64);
      if (view === "staged") stageBlocks(template.content);
      incoming.append(template.content);
      let stopPainting: (() => void) | undefined;
      const reader = createReadAlong({ seekToSentence() {}, buzz() {} });
      const detach = reader.attach(el);
      const original = globalThis.fetch;
      let release = (): void => undefined;
      const marks = new Promise<void>(resolve => { release = resolve; });
      globalThis.fetch = Object.assign(async (url: RequestInfo | URL) => {
        if (String(url).includes("units")) return Response.json({ units: [{ kind: "prose", line: 1, idx: 0, blk: 0, text: "Bay" }] });
        await marks;
        return Response.json([{ idx: 0, start_ms: 0, end_ms: 5000 }]);
      }, { preconnect: () => undefined });
      const play = (path: string, chapterPath: string) => reader.narrate({
        path, page: path === "bay/b.md" && view !== "legacy" ? path : undefined, playing: true, engineIdx: -1, currentTime: 0,
        nowPlaying: { bookSlug: "bay", bookLabel: "", chapterPath, chapterLabel: "", lang: "en", rendition: "text", cover: false },
      });
      try {
        el.scrollTop = 1600;
        play("bay/a.md", "bay/a.md");
        play("bay/a.md", "bay/b.md");
        assert.equal(el.scrollTop, 1600);
        el.replaceChildren(incoming);
        if (view === "staged") stopPainting = paintChapter(incoming, el);
        play("bay/b.md", "bay/b.md");
        assert.equal(el.scrollTop, 0);
        if (timing === "late") release();
        await new Promise(done => setTimeout(done, 60));
        assert.equal(el.scrollTop, 0);
      } finally {
        stopPainting?.();
        detach();
        release();
        globalThis.fetch = original;
      }
    }));
}

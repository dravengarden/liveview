// What the frames do while they are used: a drag moves elements without
// rendering, one Escape closes one sheet, and dock rows find their dock.

import { test } from "bun:test";
import assert from "node:assert/strict";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { Profiler, type ReactNode } from "react";
import { withDocument } from "@/testing/dom.ts";

type Act = typeof import("react").act;

/** Render `node`; `commits` counts React commits anywhere below it. */
async function mounted(
  node: ReactNode,
  run: (host: HTMLElement, act: Act, commits: () => number) => Promise<void>,
): Promise<void> {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  let commits = 0;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ThemeProvider theme={createTheme()}>
        <Profiler id="frame" onRender={() => void commits++}>{node}</Profiler>
      </ThemeProvider>,
    )
  );
  await run(host, act, () => commits);
  await act(async () => root.unmount());
  host.remove();
}

const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Pretend `element` is laid out: happy-dom measures everything as 0. */
function sized(element: HTMLElement, size: { offsetHeight?: number; clientWidth?: number }): void {
  for (const [name, value] of Object.entries(size)) {
    Object.defineProperty(element, name, { configurable: true, value });
  }
}

test("dragging a sheet follows the finger without a React render", () =>
  withDocument(async () => {
    const { DetentSheet } = await import("./detent-sheet.frame.tsx");
    let closed = 0;
    let bodyRenders = 0;
    function Body(): ReactNode {
      bodyRenders++;
      return <p>rows</p>;
    }
    await mounted(
      <DetentSheet open onClose={() => void closed++} ariaLabel="Chapters">
        <Body />
      </DetentSheet>,
      async (host, act, commits) => {
        const sheet = host.querySelector<HTMLElement>('[role="dialog"]')!;
        const scrim = sheet.parentElement!.querySelector<HTMLElement>('[aria-hidden="true"]')!;
        const bar = sheet.querySelector<HTMLElement>(":scope > div")!;
        sized(sheet, { offsetHeight: 300 });
        bar.setPointerCapture = () => undefined;
        await act(async () => void await wait(50));
        assert.equal(sheet.style.transform, "translateY(0px)");

        const pointer = (type: string, y: number): void => {
          bar.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientY: y }));
        };
        const before = commits();
        const rows = bodyRenders;
        const seen: string[] = [];
        // Not inside act(): a scheduled render would be flushed by the frames.
        pointer("pointerdown", 100);
        for (const y of [110, 130, 150, 180]) {
          pointer("pointermove", y - 5);
          pointer("pointermove", y);
          await frame();
          seen.push(sheet.style.transform);
        }
        // Two moves per frame, painted once, at the later position.
        assert.deepEqual(seen, [
          "translateY(10px)",
          "translateY(30px)",
          "translateY(50px)",
          "translateY(80px)",
        ]);
        assert.ok(Number(scrim.style.opacity) < 0.45);
        // An interrupted drag settles back instead of staying where it was.
        pointer("pointercancel", 180);
        assert.equal(sheet.style.transform, "translateY(0px)");
        assert.match(sheet.style.transition, /transform 320ms/);
        // Caught in mid-settle, it follows the finger again at once.
        pointer("pointerdown", 100);
        pointer("pointermove", 120);
        await frame();
        assert.equal(sheet.style.transform, "translateY(20px)");
        assert.equal(sheet.style.transition, "none");
        await wait(20);
        assert.equal(commits(), before);
        assert.equal(bodyRenders, rows);

        // Released past half way, it slides out and then closes, once.
        pointer("pointermove", 380);
        pointer("pointerup", 380);
        assert.equal(sheet.style.transform, "translateY(300px)");
        assert.equal(closed, 0);
        await act(async () => void await wait(400));
        assert.equal(closed, 1);
      },
    );
  }));

test("dragging the drawer moves the reader without a React render", () =>
  withDocument(async () => {
    const { NavShell } = await import("./nav-shell.frame.tsx");
    Object.defineProperty(globalThis, "innerWidth", { configurable: true, value: 390 });
    let readerRenders = 0;
    let navRenders = 0;
    function Reader(): ReactNode {
      readerRenders++;
      return <article>chapter</article>;
    }
    function Contents(): ReactNode {
      navRenders++;
      return <p>contents</p>;
    }
    await mounted(
      <NavShell
        collapsed={false}
        onCollapsedChange={() => undefined}
        mobilePresentation="sidebar"
        barPosition="bottom"
        // Any width counts as mobile.
        breakpoint={100_000}
        nav={() => <Contents />}
      >
        <Reader />
      </NavShell>,
      async (host, act, commits) => {
        const surface = host.querySelector<HTMLElement>("[data-spatial-drawer-surface]")!;
        const drawer = host.querySelector<HTMLElement>("[data-spatial-drawer]")!;
        const article = host.querySelector("article")!;
        sized(surface, { clientWidth: 400 });
        const touch = (type: string, x: number): void => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          const touches = type === "touchend" ? [] : [{ clientX: x, clientY: 200 }];
          Object.defineProperty(event, "touches", { value: touches });
          article.dispatchEvent(event);
        };
        const offset = (): number => Number(/translate3d\((-?[\d.]+)px/.exec(surface.style.transform)![1]);
        assert.ok(drawer.hasAttribute("inert"));

        const before = commits();
        const renders = [readerRenders, navRenders];
        const seen: number[] = [];
        touch("touchstart", 60);
        for (const x of [90, 130, 180, 240]) {
          touch("touchmove", x);
          await frame();
          seen.push(offset());
        }
        assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
        assert.ok(seen[0]! >= 30 && seen.at(-1)! >= 180, String(seen));
        await wait(20);
        assert.equal(commits(), before);
        assert.deepEqual([readerRenders, navRenders], renders);

        // The release opens it: React learns once, and the reader is not rendered.
        await act(async () => {
          touch("touchend", 240);
          await wait(320);
        });
        assert.ok(!drawer.hasAttribute("inert"));
        // Control: the same counter sees a real render.
        assert.ok(commits() > before);
        assert.ok(document.documentElement.hasAttribute("data-lv-spatial-drawer-open"));
        assert.equal(readerRenders, renders[0]);

        // Escape closes it from any focus.
        await act(async () => {
          globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
          await wait(320);
        });
        assert.ok(drawer.hasAttribute("inert"));
        assert.equal(offset(), 0);
      },
    );
  }));

test("on a wide screen the toggle asks to collapse the sidebar, and the owner decides", () =>
  withDocument(async () => {
    const { NavShell } = await import("./nav-shell.frame.tsx");
    const asked: boolean[] = [];
    const shell = (collapsed: boolean): ReactNode => (
      <NavShell
        collapsed={collapsed}
        onCollapsedChange={(next) => void asked.push(next)}
        // No width counts as mobile.
        breakpoint={1}
        nav={() => <nav>contents</nav>}
      >
        chapter
      </NavShell>
    );
    for (const collapsed of [false, true]) {
      await mounted(shell(collapsed), async (host, act) => {
        assert.equal(host.querySelector("nav") !== null, !collapsed);
        const label = collapsed ? "Open navigation" : "Collapse navigation";
        const toggle = host.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;
        await act(async () => toggle.click());
        assert.equal(host.querySelector("nav") !== null, !collapsed);
      });
    }
    assert.deepEqual(asked, [true, false]);
  }));

test("one Escape closes one sheet, the last opened first", () =>
  withDocument(async () => {
    const { DetentSheet } = await import("./detent-sheet.frame.tsx");
    const { useState } = await import("react");
    function Sheets(): ReactNode {
      const [open, setOpen] = useState(["below", "above"]);
      return ["below", "above"].map((name) => (
        <DetentSheet
          key={name}
          open={open.includes(name)}
          onClose={() => setOpen((prev) => prev.filter((other) => other !== name))}
          ariaLabel={name}
        >
          {name}
        </DetentSheet>
      ));
    }
    await mounted(<Sheets />, async (host, act) => {
      const open = (): (string | null)[] =>
        [...host.querySelectorAll('[role="dialog"]')].map((sheet) => sheet.getAttribute("aria-label"));
      const escape = (): Promise<void> =>
        act(async () => {
          globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
          await wait(400);
        });
      assert.deepEqual(open(), ["below", "above"]);
      await escape();
      assert.deepEqual(open(), ["below"]);
      await escape();
      assert.deepEqual(open(), []);
    });
  }));

test("dock rows go to the nearest dock's slots, and stay inline without one", () =>
  withDocument(async () => {
    const { BottomDock, DockPortal } = await import("./bottom-dock.frame.tsx");
    const row = <DockPortal slot="accessory"><i>transport</i></DockPortal>;
    await mounted(
      <>
        <section><BottomDock bar="outer">{<div><BottomDock bar="inner" lift="12px">{row}</BottomDock></div>}</BottomDock></section>
        <aside>{row}</aside>
      </>,
      async (host) => {
        const [first, second] = [...host.querySelectorAll("i")].map((element) => element.parentElement!);
        assert.equal(first!.dataset["lvDockSlot"], "accessory");
        assert.match(first!.parentElement!.textContent, /inner/);
        assert.equal(second!.tagName, "ASIDE");
        assert.equal(host.querySelector<HTMLElement>("div div")!.style.getPropertyValue("--lv-dock-h"), "calc(0px + 12px)");
      },
    );
    assert.equal(document.documentElement.style.getPropertyValue("--lv-dock-max-h"), "0px");
  }));

test("the lightbox steps with the arrow keys and closes on Escape", () =>
  withDocument(async () => {
    const { ImageLightbox } = await import("./image-lightbox.frame.tsx");
    const { useState } = await import("react");
    const images = ["a", "b"].map((name) => ({ src: `/${name}.png`, alt: name }));
    function Gallery(): ReactNode {
      const [index, setIndex] = useState<number | null>(0);
      return <ImageLightbox images={images} index={index} onIndex={setIndex} onClose={() => setIndex(null)} />;
    }
    await mounted(<Gallery />, async (_host, act) => {
      const press = async (key: string): Promise<string | null> => {
        await act(async () => void globalThis.dispatchEvent(new KeyboardEvent("keydown", { key })));
        return document.querySelector('[role="dialog"] img')?.getAttribute("alt") ?? null;
      };
      assert.equal(await press("ArrowLeft"), "a");
      assert.equal(await press("ArrowRight"), "b");
      assert.equal(await press("ArrowRight"), "b");
      assert.equal(await press("Escape"), null);
    });
  }));

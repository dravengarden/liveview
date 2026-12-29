import { test } from "bun:test";
import assert from "node:assert/strict";
import { mergeFixtures, valueFixture } from "@construct/core";
import { RegistryContext } from "@effect/atom-react";
import { Effect, Layer } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { English } from "@/i18n/i18n.fixtures.ts";
import type { LibraryOperation, UserLibrary } from "@/libraryOrganization.domain.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import { AT_ROOT } from "./browse.domain.ts";
// Loaded before any document exists; see library.test.tsx.
import { LibrarySheetsConnector } from "./library-sheets.connector.tsx";
import { Shelved } from "./library.fixtures.ts";
import { browse, openSheet } from "./library.model.ts";
import { OrganizationRejected, UserOrganization } from "./library.service.ts";
import { useHeldWhileClosed } from "./use-held-while-closed.ts";

const buttonNamed = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find((button) =>
    button.textContent === name || button.getAttribute("aria-label") === name
  );
  assert.ok(found, `button "${name}"`);
  return found;
};

test("the organizer files titles, keeps the selection when refused, and clears it when done", () =>
  withDocument(async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const library = memoryStore<UserLibrary | null>({
      revision: 1,
      directories: [
        { id: "out", name: "Outdoors", parent: null },
        { id: "coast", name: "Coast", parent: "out" },
      ],
      placements: { tides: "coast" },
    });
    const received: (readonly LibraryOperation[])[] = [];
    let answer: "refuse" | "interrupt" | "accept" = "refuse";
    const registry = seededRegistry(Layer.mergeAll(
      mergeFixtures(English, Shelved),
      valueFixture(UserOrganization, {
        library,
        canUndo: memoryStore(false),
        change: (operations) =>
          Effect.suspend(() => {
            received.push(operations);
            if (answer === "accept") return Effect.void;
            return answer === "interrupt"
              ? Effect.interrupt
              : Effect.fail(new OrganizationRejected({ message: "Folder is full" }));
          }),
        undo: Effect.void,
      }),
    ));
    registry.set(browse, { ...AT_ROOT, directory: "coast" });
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <LibrarySheetsConnector navigate={() => undefined} />
        </RegistryContext.Provider>,
      )
    );
    await act(async () => registry.set(openSheet, "organize"));
    const box = (): HTMLInputElement => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => box().click());
    assert.equal(box().checked, true);

    await act(async () => buttonNamed("Move selected content").click());
    // The destination starts at the parent of the folder being organized.
    assert.deepEqual(received, [[{ op: "place", slug: "tides", directory: "out" }]]);
    assert.match(document.querySelector('[role="alert"]')!.textContent!, /Folder is full/);
    assert.equal(box().checked, true);

    // Not a success, and not an empty message either.
    answer = "interrupt";
    await act(async () => buttonNamed("Move selected content").click());
    assert.ok(document.querySelector('[role="alert"]')?.textContent);
    assert.equal(box().checked, true);

    answer = "accept";
    await act(async () => buttonNamed("Move selected content").click());
    assert.equal(received.length, 3);
    assert.equal(box().checked, false);
    assert.equal(document.querySelector('[role="alert"]'), null);
    await act(async () => root.unmount());
  }));

test("a created folder's name is cleared before another can be created", () =>
  withDocument(async () => {
    const { act } = await import("react");
    const { flushSync } = await import("react-dom");
    const { createRoot } = await import("react-dom/client");
    let accept = (): void => undefined;
    const registry = seededRegistry(Layer.mergeAll(
      mergeFixtures(English, Shelved),
      valueFixture(UserOrganization, {
        library: memoryStore<UserLibrary | null>({ revision: 1, directories: [], placements: {} }),
        canUndo: memoryStore(false),
        change: () =>
          Effect.promise(() =>
            new Promise<void>((done) => {
              accept = done;
            })
          ),
        undo: Effect.void,
      }),
    ));
    registry.set(openSheet, "organize");
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <LibrarySheetsConnector navigate={() => undefined} />
        </RegistryContext.Provider>,
      )
    );
    const name = document.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!;
    const value = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(name), "value")!;
    await act(async () => {
      value.set!.call(name, "Rocks");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const create = buttonNamed("Create subdirectory");
    assert.equal(create.disabled, false);
    await act(async () => create.click());
    assert.equal(create.disabled, true);

    await act(async () => {
      accept();
      // Commit whatever is pending after every step of the answer.
      for (let step = 0; step < 100; step++) {
        await Promise.resolve();
        flushSync(() => undefined);
        assert.equal(create.disabled, true, `step ${step}`);
      }
    });
    assert.equal(name.value, "");
    assert.equal(create.disabled, true, "an empty name");
    await act(async () => root.unmount());
  }));

test("a closed sheet catches up after a quiet delay, an open one at once", () =>
  withDocument(async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const seen: string[] = [];
    function Sheet({ value, open }: { readonly value: string; readonly open: boolean }) {
      seen.push(useHeldWhileClosed(value, open, 30));
      return null;
    }
    const last = (): string | undefined => seen[seen.length - 1];
    const root = createRoot(document.createElement("div"));
    const show = (value: string, open: boolean) =>
      act(async () => root.render(<Sheet value={value} open={open} />));
    await show("a", false);
    await show("b", false);
    assert.equal(last(), "a");
    await act(async () => new Promise((done) => setTimeout(done, 60)));
    assert.equal(last(), "b");
    await show("c", true);
    assert.equal(last(), "c");
    await show("d", false);
    assert.equal(last(), "c");
    await act(async () => root.unmount());
  }));

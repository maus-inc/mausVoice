// @vitest-environment jsdom
import { menuLabels } from "../../../test/helpers/context-menu";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, StrictMode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Term } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";

const termMocks = vi.hoisted(() => ({ deleteTerm: vi.fn() }));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return {
    ...actual,
    invoke: vi.fn(async () => null),
  };
});

vi.mock("../../repos", () => ({
  getTermRepo: () => ({
    deleteTerm: termMocks.deleteTerm,
  }),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import { ContextMenuProvider } from "../common/ContextMenu";
import { DictionaryRow } from "./DictionaryRow";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

const seedRow = () => {
  produceAppState((draft) => {
    draft.termById["term-1"] = {
      id: "term-1",
      sourceValue: "foo",
      destinationValue: "bar",
      isReplacement: true,
      isGlobal: false,
    } as unknown as Term;
    draft.dictionary.termIds = ["term-1"];
  });
};

describe("DictionaryRow context menu", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
    resetState();
    seedRow();
    termMocks.deleteTerm.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    container.remove();
    resetState();
  });

  const renderRow = async (withProvider = false) => {
    const mounted = createRoot(container);
    root = mounted;
    await act(async () => {
      mounted.render(
        createElement(
          StrictMode,
          null,
          withProvider
            ? createElement(
                ContextMenuProvider,
                null,
                createElement(DictionaryRow, { id: "term-1" }),
              )
            : createElement(DictionaryRow, { id: "term-1" }),
        ),
      );
    });
  };

  it("shows no context menu on the row and does not delete the term", async () => {
    await renderRow();

    const row = container.querySelector<HTMLElement>(
      '[data-dictionary-row="term-1"]',
    );
    if (!row) throw new Error("DictionaryRow rendered no row element");
    act(() => {
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 50,
          clientY: 50,
        }),
      );
    });

    // Rows have no right-click menu of their own: removal is only the
    // inline minus button. The old row handler opened a Delete menu here.
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(termMocks.deleteTerm).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-dictionary-row="term-1"]'),
    ).not.toBeNull();
  });

  it("routes editable fields to the provider clipboard menu instead of Delete", async () => {
    await renderRow(true);

    const input = container.querySelector<HTMLInputElement>("input");
    if (!input) throw new Error("DictionaryRow rendered no editable input");
    input.setSelectionRange(0, 3);
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 50,
      clientY: 50,
    });
    act(() => {
      input.dispatchEvent(event);
    });

    const labels = menuLabels(document.querySelector('[role="menu"]'));
    expect(event.defaultPrevented).toBe(true);
    expect(labels.some((label) => label.startsWith("Copy"))).toBe(true);
    expect(labels.some((label) => label.startsWith("Paste"))).toBe(true);
    expect(labels).not.toContain("Delete");
  });
});

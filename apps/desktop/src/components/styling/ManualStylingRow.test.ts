// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@maus-inc/types";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

const { deleteToneMock } = vi.hoisted(() => ({
  deleteToneMock: vi.fn(() => Promise.resolve()),
}));

vi.mock("react-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-intl")>();
  return {
    ...actual,
    useIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage,
    }),
    FormattedMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
  };
});

vi.mock("../../actions/tone.actions", () => ({
  deleteTone: deleteToneMock,
  openToneEditorDialog: vi.fn(),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useLocation: () => ({ pathname: "/" }),
  };
});

import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { ManualStylingRow } from "./ManualStylingRow";

ensureUiHarness();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  deleteToneMock.mockResolvedValue(undefined);
  const state = structuredClone(INITIAL_APP_STATE);
  state.toneById = {
    tone1: {
      id: "tone1",
      name: "My Style",
      promptTemplate: "Write plainly.",
      isSystem: false,
      createdAt: 0,
      sortOrder: 0,
    },
  };
  setAppState(state, true);

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

const openRowContextMenu = () => {
  const row = container.firstElementChild as HTMLElement;
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 100,
    clientY: 100,
  });
  act(() => {
    row.dispatchEvent(event);
  });
  return event;
};

describe("ManualStylingRow action menu", () => {
  it("announces the selected row as current without nesting a Radio input", () => {
    setAppState({
      userById: {
        "local-user-id": {
          id: "local-user-id",
          activeToneIds: ["tone1"],
          selectedToneId: "tone1",
        } as User,
      },
    });
    act(() => {
      root.render(createElement(ManualStylingRow, { id: "tone1" }));
    });
    const row = container.querySelector<HTMLElement>(
      '[data-manual-style-row="tone1"] .MuiListItemButton-root',
    )!;
    // aria-current, not aria-pressed: the row represents the current style
    // in a set instead of being a toggle button that can be un-pressed.
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.querySelector("input")).toBeNull();
  });

  it("names the rendered menu from its trigger and returns focus after Escape", async () => {
    act(() => {
      root.render(createElement(ManualStylingRow, { id: "tone1" }));
    });
    const trigger = container.querySelector<HTMLButtonElement>(
      "button[data-manual-style-more]",
    )!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      trigger.focus();
      trigger.click();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });

    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(trigger.id).toBeTruthy();
    expect(menu.getAttribute("aria-labelledby")).toBe(trigger.id);
    expect(document.getElementById(trigger.id)).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(
      menu.querySelector('[role="menuitem"]'),
    );
    const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("Edit");
    expect(items[1].textContent).toContain("View full prompt");
    expect(items[2].textContent).toContain("Delete");
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "End",
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
    expect(document.activeElement).toBe(items[2]);

    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });
});

describe("ManualStylingRow destructive delete", () => {
  it("asks for confirmation instead of deleting directly", async () => {
    act(() => {
      root.render(createElement(ManualStylingRow, { id: "tone1" }));
    });
    openRowContextMenu();
    expect(
      document.querySelector('[role="menu"]')?.getAttribute("aria-label"),
    ).toBe("Context menu");

    const deleteItem = Array.from(
      document.querySelectorAll('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Delete")) as HTMLElement;
    expect(deleteItem).toBeTruthy();

    act(() => {
      deleteItem.click();
    });

    // No deletion happened yet: the confirmation dialog is up.
    expect(deleteToneMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "Are you sure you want to delete this style?",
    );

    const confirmButton = Array.from(document.querySelectorAll("button")).find(
      (el) => el.textContent?.trim() === "Delete",
    ) as HTMLElement;
    expect(confirmButton).toBeTruthy();

    await act(async () => {
      confirmButton.click();
    });
    expect(deleteToneMock).toHaveBeenCalledTimes(1);
    expect(deleteToneMock).toHaveBeenCalledWith("tone1");
  });

  it("does not delete when the confirmation is cancelled", async () => {
    act(() => {
      root.render(createElement(ManualStylingRow, { id: "tone1" }));
    });
    openRowContextMenu();
    const deleteItem = Array.from(
      document.querySelectorAll('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Delete")) as HTMLElement;
    act(() => {
      deleteItem.click();
    });

    const cancelButton = Array.from(document.querySelectorAll("button")).find(
      (el) => el.textContent?.trim() === "Cancel",
    ) as HTMLElement;
    await act(async () => {
      cancelButton.click();
    });

    expect(deleteToneMock).not.toHaveBeenCalled();
  });

  it("focuses the warning and locks dismissal and duplicate deletes while pending", async () => {
    let reject!: (reason: Error) => void;
    deleteToneMock.mockReturnValueOnce(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    act(() => root.render(createElement(ManualStylingRow, { id: "tone1" })));
    openRowContextMenu();
    const item = Array.from(
      document.querySelectorAll('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Delete")) as HTMLElement;
    await act(async () => item.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const buttons = Array.from(dialog.querySelectorAll("button"));
    const cancel = buttons.find((el) => el.textContent?.trim() === "Cancel")!;
    const confirm = buttons.find((el) => el.textContent?.trim() === "Delete")!;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    const warning = dialog.querySelector<HTMLElement>('[role="region"]')!;
    expect(document.activeElement).toBe(warning);
    expect(warning.textContent).toContain("delete this style");
    expect(deleteToneMock).not.toHaveBeenCalled();
    act(() => {
      confirm.focus();
      confirm.click();
      confirm.click();
    });
    expect(deleteToneMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(confirm);
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      cancel.click();
      confirm.click();
    });
    expect(deleteToneMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(document.body.textContent).toContain(
      "Are you sure you want to delete this style?",
    );
    await act(async () => reject(new Error("unavailable")));
    expect(document.body.textContent).toContain(
      "Are you sure you want to delete this style?",
    );
    expect(cancel.disabled).toBe(false);
    expect(confirm.disabled).toBe(false);
  });

  it("keeps the dialog open and swallows the rejection when delete fails", async () => {
    deleteToneMock.mockRejectedValueOnce(new Error("db unavailable"));
    act(() => {
      root.render(createElement(ManualStylingRow, { id: "tone1" }));
    });
    openRowContextMenu();
    const deleteItem = Array.from(
      document.querySelectorAll('[role="menuitem"]'),
    ).find((el) => el.textContent?.includes("Delete")) as HTMLElement;
    act(() => {
      deleteItem.click();
    });
    const confirmButton = Array.from(document.querySelectorAll("button")).find(
      (el) => el.textContent?.trim() === "Delete",
    ) as HTMLElement;

    await act(async () => {
      confirmButton.click();
    });

    expect(deleteToneMock).toHaveBeenCalledTimes(1);
    // Dialog stays open so the failure is not mistaken for success.
    expect(document.body.textContent).toContain(
      "Are you sure you want to delete this style?",
    );
  });
});

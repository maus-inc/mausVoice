// @vitest-environment jsdom
import type { Tone } from "@maus-inc/types";
import { Dialog, ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openEditor: vi.fn(),
  markChecklist: vi.fn(),
  onToneChange: vi.fn(),
}));
vi.mock("../../actions/tone.actions", () => ({
  openToneEditorDialog: mocks.openEditor,
}));
vi.mock("../../actions/local-storage.actions", () => ({
  setLocalStorageValue: mocks.markChecklist,
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { theme } from "../../theme";
import { ToneSelect } from "./ToneSelect";

ensureUiHarness();

const makeTone = (
  id: string,
  name: string,
  overrides: Partial<Tone> = {},
): Tone => ({
  id,
  name,
  promptTemplate: `${name} prompt`,
  isSystem: false,
  createdAt: 0,
  sortOrder: 0,
  ...overrides,
});

const BUILT_IN = makeTone("default", "Polished", {
  isSystem: true,
  sortOrder: 0,
});
const CUSTOM = makeTone("my-style", "Project update", { sortOrder: -1 });

describe("ToneSelect off-state labels", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (
    postProcessingOff: boolean,
    label?: string,
    addToneTargetId?: string,
    disabled = false,
  ) =>
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(ToneSelect, {
              value: "default",
              onToneChange: mocks.onToneChange,
              postProcessingOff,
              addToneTargetId,
              disabled,
              ...(label ? { label } : { ariaLabel: "Writing style" }),
            }),
          ),
        ),
      );
    });

  const openMenu = () => {
    const combobox = document.querySelector('[role="combobox"]');
    if (!combobox) {
      throw new Error("Expected the style select to render");
    }
    act(() => {
      combobox.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 }),
      );
    });
  };

  const openManagementMenu = () => {
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]',
    );
    if (!trigger) throw new Error("Expected the style management menu");
    act(() => trigger.click());
    return trigger;
  };

  const option = (name: string): string | undefined => {
    const match = [...document.querySelectorAll('[role="option"]')].find(
      (element) => element.textContent?.startsWith(name),
    );
    return match?.textContent ?? undefined;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    setAppState((state) => ({
      ...state,
      toneById: { default: BUILT_IN, "my-style": CUSTOM },
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("closes the style list on Escape without dismissing its containing dialog", async () => {
    const onDialogClose = vi.fn();
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(
              Dialog,
              { open: true, onClose: onDialogClose },
              createElement(ToneSelect, {
                value: "default",
                onToneChange: mocks.onToneChange,
                ariaLabel: "Writing style",
              }),
            ),
          ),
        ),
      );
    });

    openMenu();
    const combobox = document.querySelector<HTMLElement>('[role="combobox"]')!;
    expect(combobox.getAttribute("aria-expanded")).toBe("true");
    expect(combobox.textContent).toContain("Polished");
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
    await act(async () => {
      listbox.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 400));
    });

    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(onDialogClose).not.toHaveBeenCalled();
    expect(combobox.getAttribute("aria-expanded")).toBe("false");
    expect(combobox.textContent).toContain("Polished");
    expect(document.activeElement).toBe(
      document.querySelector('[role="combobox"]'),
    );
  });

  it("associates the visible default-style label with the picker and its list", () => {
    render(false, "Default style");
    const picker = container.querySelector<HTMLElement>('[role="combobox"]')!;
    const labelId = picker.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId!)?.textContent).toBe(
      "Default style",
    );
    openMenu();
    expect(
      document
        .querySelector('[role="listbox"]')
        ?.getAttribute("aria-labelledby"),
    ).toBe(labelId);
  });

  it("names the per-app list using its visually hidden label", () => {
    render(false);
    const picker = container.querySelector<HTMLElement>('[role="combobox"]')!;
    const labelId = picker.getAttribute("aria-labelledby");
    expect(document.getElementById(labelId!)?.textContent).toBe(
      "Writing style",
    );
    openMenu();
    expect(
      document
        .querySelector('[role="listbox"]')
        ?.getAttribute("aria-labelledby"),
    ).toBe(labelId);
  });

  it("labels a custom style as needing AI post-processing while it is off", () => {
    render(true);
    openMenu();

    // A custom style is a free-form prompt, so with no provider the app cannot
    // produce the text the option promises. Saying so in the menu is what keeps
    // the off state from presenting it as a local choice.
    expect(option("Project update")).toBe("Project updateNeeds AI");
    expect(option("Polished")).toBe("Polished");
  });

  it("shows the managed-style restriction as part of the option", () => {
    setAppState((state) => ({
      ...state,
      toneById: {
        ...state.toneById,
        "my-style": { ...CUSTOM, isGlobal: true },
      },
    }));
    render(false);
    openMenu();
    expect(option("Project update")).toContain(
      "This is a global style and cannot be edited",
    );
  });

  it("opens the new-style editor from the management menu, not the listbox", async () => {
    render(false);
    openMenu();
    expect(option("New style")).toBeUndefined();
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    openManagementMenu();
    const add = [
      ...document.querySelectorAll<HTMLElement>("[role='menuitem']"),
    ].find((item) => item.textContent?.includes("New style"));
    expect(add).toBeDefined();
    await act(async () => {
      add!.click();
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(mocks.openEditor).toHaveBeenCalledWith({
      mode: "create",
      targetId: null,
    });
    expect(mocks.onToneChange).not.toHaveBeenCalled();
  });

  it("passes the app target when creating from a per-app picker", async () => {
    render(false, undefined, "target-123");
    openManagementMenu();
    const add = [
      ...document.querySelectorAll<HTMLElement>("[role='menuitem']"),
    ].find((item) => item.textContent?.includes("New style"))!;
    await act(async () => {
      add.click();
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(mocks.openEditor).toHaveBeenCalledWith({
      mode: "create",
      targetId: "target-123",
    });
    expect(mocks.onToneChange).not.toHaveBeenCalled();
  });

  it("selects a style without opening the editor", () => {
    render(false);
    openMenu();
    const choice = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((element) => element.textContent?.startsWith("Project update"))!;
    act(() => choice.click());
    expect(mocks.onToneChange).toHaveBeenCalledWith("my-style");
    expect(mocks.markChecklist).toHaveBeenCalledWith(
      "mausvoice:checklist-writing-style",
      true,
    );
    expect(mocks.openEditor).not.toHaveBeenCalled();
  });

  it("keeps editor actions in a separate management menu", async () => {
    render(false);
    const editMenuButton = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]',
    );
    expect(editMenuButton).not.toBeNull();
    const ids = editMenuButton!.getAttribute("aria-labelledby")!.split(" ");
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
      "Manage styles",
      "Writing style",
    ]);
    openMenu();
    expect(document.querySelector('[role="option"] button')).toBeNull();
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    act(() => editMenuButton!.click());
    const edit = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.includes("Project update"));
    expect(edit).not.toBeNull();
    expect(
      document.querySelector('[role="menu"]')?.getAttribute("aria-labelledby"),
    ).toBe(editMenuButton!.getAttribute("aria-labelledby"));
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain(
      "Polished",
    );
    await act(async () => {
      edit!.click();
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(mocks.openEditor).toHaveBeenCalledWith({
      mode: "edit",
      toneId: "my-style",
    });
    expect(mocks.onToneChange).not.toHaveBeenCalled();
  });

  it("keeps the edit tooltip on keyboard focus and dismisses it with Escape", async () => {
    vi.useFakeTimers();
    try {
      render(false);
      const edit = container.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="menu"]',
      )!;
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
        );
        edit.focus();
      });
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
        "Manage styles",
      );
      act(() => {
        edit.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        edit.dispatchEvent(
          new MouseEvent("mouseout", {
            bubbles: true,
            relatedTarget: document.body,
          }),
        );
      });
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(
        document.querySelector<HTMLElement>('[role="tooltip"] > div')?.style
          .opacity,
      ).toBe("1");
      act(() =>
        edit.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
      );
      await act(async () => vi.advanceTimersByTimeAsync(300));
      const tooltip = document.querySelector<HTMLElement>(
        '[role="tooltip"] > div',
      );
      expect(tooltip === null || tooltip.style.opacity === "0").toBe(true);
      expect(document.activeElement).toBe(edit);
      expect(mocks.openEditor).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("disables both selection and editing when the picker is disabled", () => {
    render(false, undefined, undefined, true);
    const edit = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]',
    )!;
    expect(edit.disabled).toBe(true);
    expect(
      container
        .querySelector('[role="combobox"]')
        ?.getAttribute("aria-disabled"),
    ).toBe("true");
    act(() => edit.click());
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(mocks.openEditor).not.toHaveBeenCalled();
  });

  it("keeps style creation available when no existing style is editable", () => {
    setAppState((state) => ({
      ...state,
      toneById: {
        default: BUILT_IN,
        "my-style": { ...CUSTOM, isGlobal: true },
      },
    }));
    render(false);
    openManagementMenu();
    const menuItems = [...document.querySelectorAll('[role="menuitem"]')];
    expect(menuItems).toHaveLength(1);
    expect(menuItems[0].textContent).toContain("New style");
  });

  it("keeps a local-profile style selectable but out of the separate edit menu", () => {
    setAppState((state) => ({
      ...state,
      toneById: {
        ...state.toneById,
        local: makeTone("local", "Local profile", {
          localProfileId: "profile-one",
        }),
      },
    }));
    render(false);
    openMenu();
    expect(option("Local profile")).toContain("Local profile");
    const localOption = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((item) => item.textContent?.startsWith("Local profile"))!;
    act(() => localOption.click());
    expect(mocks.onToneChange).toHaveBeenCalledWith("local");
    const edit = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]',
    )!;
    act(() => edit.click());
    expect(document.querySelector('[role="menu"]')?.textContent).toContain(
      "Project update",
    );
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain(
      "Local profile",
    );
    expect(mocks.openEditor).not.toHaveBeenCalled();
  });

  it("leaves every option unlabelled once post-processing is on", () => {
    render(false);
    openMenu();

    expect(option("Project update")).toBe("Project update");
    expect(option("Polished")).toBe("Polished");
  });
});

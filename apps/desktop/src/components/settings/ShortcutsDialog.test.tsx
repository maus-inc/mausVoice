// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "@mui/material";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

vi.mock("../../hooks/tauri.hooks", () => ({ useTauriListen: () => {} }));

// The dialog's key rows read the platform to show its default combos.
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));

import { theme } from "../../theme";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { seedManualStyles } from "../../../test/helpers/tone-test.utils";
import { requireElement } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { ShortcutsDialog } from "./ShortcutsDialog";

ensureUiHarness();

/**
 * The dialog lists the assistant keys whether or not Assistant mode is on, and
 * says what pressing one does in that state. The Help page's dead-end action
 * was the same defect in a card (issue #355): a control that promised an
 * assistant feature the person had not enabled. Here the promise is words, so
 * the words are what the test reads.
 */
describe("ShortcutsDialog assistant rows", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = async () => {
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(ShortcutsDialog),
          ),
        ),
      );
    });
  };

  const dialogText = () =>
    requireElement(document.querySelector('[role="dialog"]'), "the dialog")
      .textContent ?? "";

  const setAssistantMode = (enabled: boolean) =>
    act(() => {
      setAppState((state) => ({
        ...state,
        local: { ...state.local, assistantModeEnabled: enabled },
      }));
    });

  beforeEach(() => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.shortcutsDialogOpen = true;
    state.settings.hotkeysStatus = "success";
    setAppState(state, true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("explains what an assistant key does while the feature is off", async () => {
    await render();

    expect(dialogText()).toContain("Assistant mode");
    // The hold key is disabled rather than routed, so its hint names the
    // switch without promising a click it cannot perform. The Open chat key
    // routes to the setting, so its hint describes the press itself rather
    // than the state it would unlock.
    expect(dialogText()).toContain("Needs Assistant mode turned on.");
    expect(dialogText()).toContain(
      "Opens the Assistant mode setting while the feature is off.",
    );
  });

  it("describes the real behaviour while the feature is on", async () => {
    setAssistantMode(true);
    await render();

    expect(dialogText()).toContain(
      "Dictate commands for the AI to follow instead of just cleaning up text.",
    );
    expect(dialogText()).toContain(
      "Open the current assistant conversation in the main window.",
    );
    expect(dialogText()).not.toContain("Needs Assistant mode turned on.");
    expect(dialogText()).not.toContain(
      "Opens the Assistant mode setting while the feature is off.",
    );
  });

  it("keeps every assistant key listed in both states", async () => {
    await render();
    const count = (needle: string) => dialogText().split(needle).length - 1;
    // "Open chat" appears in its own title and nowhere else, so its count is
    // the row count. The hint in the off state adds two mentions of the
    // feature's name, which is why the title is counted this way.
    expect(count("Open chat")).toBe(1);
    expect(count("Assistant mode")).toBeGreaterThanOrEqual(1);

    act(() => {
      setAppState((state) => ({
        ...state,
        local: { ...state.local, assistantModeEnabled: true },
      }));
    });

    expect(count("Open chat")).toBe(1);
    expect(count("Assistant mode")).toBeGreaterThanOrEqual(1);
  });

  it("groups the conditional style keys under a heading, and only in manual styling", async () => {
    await render();

    // App styling has no style-switching keys, so it has no group to name.
    expect(dialogText()).not.toContain("Style switching");

    act(() => {
      seedManualStyles("default");
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          shortcutsDialogOpen: true,
          hotkeysStatus: "success",
        },
      }));
    });

    // The outline is the dialog title followed by the group: one h2 from
    // DialogTitle and a subordinate h3, with no second heading for the title
    // text and no level jump back up from an inner h6.
    const dialog = requireElement(
      document.querySelector('[role="dialog"]'),
      "the dialog",
    );
    const outline = [...dialog.querySelectorAll("h1,h2,h3,h4,h5,h6")].map(
      (node) => node.tagName.toLowerCase(),
    );
    expect(outline).toEqual(["h2", "h3"]);
    const headings = [...dialog.querySelectorAll("h3")].map(
      (node) => node.textContent,
    );
    expect(headings).toContain("Style switching");
    expect(dialogText()).toContain("Next writing style");
    expect(dialogText()).toContain("Previous writing style");
  });

  it("renders a content-shaped skeleton while loading and a retryable error state on failure", async () => {
    act(() => {
      setAppState((state) => ({
        ...state,
        settings: { ...state.settings, hotkeysStatus: "idle" },
      }));
    });
    await render();

    expect(
      document.querySelector('[data-testid="shortcuts-dialog-skeleton"]'),
    ).not.toBeNull();
    expect(dialogText()).not.toContain("Hold to dictate");

    act(() => {
      setAppState((state) => ({
        ...state,
        settings: { ...state.settings, hotkeysStatus: "error" },
      }));
    });

    expect(
      document.querySelector('[data-testid="shortcuts-dialog-skeleton"]'),
    ).toBeNull();
    expect(dialogText()).toContain("Could not load shortcuts");
    expect(dialogText()).toContain("Try again");
    expect(dialogText()).not.toContain("Hold to dictate");
  });
});

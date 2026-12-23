// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "@mui/material";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { THEME_PROVIDER_CONFIG, theme } from "../../theme";

const mocks = vi.hoisted(() => ({
  loadTones: vi.fn(async () => {}),
  loadAppTargets: vi.fn(async () => {}),
  setActiveTone: vi.fn(async () => {}),
  openToneEditorDialog: vi.fn(),
  showErrorSnackbar: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));

vi.mock("../../actions/tone.actions", () => ({
  loadTones: mocks.loadTones,
  setActiveTone: mocks.setActiveTone,
  openToneEditorDialog: mocks.openToneEditorDialog,
}));

vi.mock("../../actions/app-target.actions", () => ({
  loadAppTargets: mocks.loadAppTargets,
}));

vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.showErrorSnackbar,
}));

vi.mock("./ManualAddStyle", () => ({
  ManualAddStyle: () => createElement("div", { "data-testid": "add-style" }),
}));

vi.mock("./ManualStylingRow", () => ({
  ManualStylingRow: ({ id }: { id: string }) =>
    createElement("div", { "data-testid": `manual-row-${id}` }, id),
}));

vi.mock("./AppStylingRow", () => ({
  AppStylingRow: ({ id }: { id: string }) =>
    createElement("div", { "data-testid": `app-row-${id}` }, id),
}));

vi.mock("../tones/ToneSelect", () => ({
  ToneSelect: () => createElement("div", { "data-testid": "tone-select" }),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { AppStylingLayout } from "./AppStylingLayout";
import { ManualStylingLayout } from "./ManualStylingLayout";

ensureUiHarness();

describe("Styling layouts loading, error, and empty states", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  const renderNode = async (node: React.ReactElement) => {
    await act(async () => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            ThemeProvider,
            { theme, ...THEME_PROVIDER_CONFIG },
            node as never,
          ),
        ),
      );
    });
  };

  it("distinguishes loading, error, and empty states in ManualStylingLayout", async () => {
    produceAppState((draft) => {
      draft.tones.status = "loading";
    });
    await renderNode(createElement(ManualStylingLayout));

    expect(
      container.querySelector('[data-testid="manual-styling-list-skeleton"]'),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("No styles yet");

    act(() => {
      produceAppState((draft) => {
        draft.tones.status = "error";
      });
    });

    expect(
      container.querySelector('[data-testid="manual-styling-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("Couldn't load your styles.");
    expect(container.textContent).not.toContain("No styles yet");

    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Try again"),
    );
    expect(retryButton).toBeDefined();
    mocks.loadTones.mockClear();
    await act(async () => {
      retryButton?.click();
    });
    expect(mocks.loadTones).toHaveBeenCalledTimes(1);

    act(() => {
      produceAppState((draft) => {
        draft.tones.status = "success";
      });
    });
    expect(container.textContent).toContain("No styles yet");
    // The header carries the contained "Add Style", so the empty page explains
    // the state and leaves the action where it already is.
    expect(
      container.querySelector("[data-empty-state]")?.querySelector("button"),
    ).toBeNull();
  });

  it("distinguishes loading, error, and empty states in AppStylingLayout", async () => {
    produceAppState((draft) => {
      draft.tones.status = "loading";
      draft.tones.appTargetsStatus = "loading";
    });
    await renderNode(createElement(AppStylingLayout));

    expect(
      container.querySelector('[data-testid="app-styling-list-skeleton"]'),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("How it works");

    act(() => {
      produceAppState((draft) => {
        draft.tones.status = "success";
        draft.tones.appTargetsStatus = "error";
      });
    });

    expect(
      container.querySelector('[data-testid="app-styling-list-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("Couldn't load your app styles.");
    expect(container.textContent).not.toContain("How it works");

    const retryButton = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Try again"),
    );
    expect(retryButton).toBeDefined();
    mocks.loadTones.mockClear();
    mocks.loadAppTargets.mockClear();
    await act(async () => {
      retryButton?.click();
    });
    expect(mocks.loadTones).toHaveBeenCalledTimes(1);
    expect(mocks.loadAppTargets).toHaveBeenCalledTimes(1);

    act(() => {
      produceAppState((draft) => {
        draft.tones.appTargetsStatus = "success";
      });
    });
    expect(container.textContent).toContain("How it works");

    const frame = container.querySelector("[data-state-message]");
    expect(frame).not.toBeNull();
    expect(frame?.querySelector("h2")?.textContent).toBe("How it works");
    // The registration steps are the only guidance this page offers, so the
    // shared frame has to keep all three rather than collapse them.
    for (const step of ["1.", "2.", "3."]) {
      expect(frame?.textContent).toContain(step);
    }
  });
});

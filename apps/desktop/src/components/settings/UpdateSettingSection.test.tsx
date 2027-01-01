// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: () => Promise.resolve("0.1.6"),
}));

vi.mock("../../actions/updater.actions", () => ({
  checkForAppUpdates: vi.fn(() => Promise.resolve()),
  openUpdateDialog: vi.fn(() => Promise.resolve()),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { INITIAL_APP_STATE } from "../../state/app.state";
import {
  INITIAL_UPDATER_STATE,
  type UpdaterState,
} from "../../state/updater.state";
import { produceAppState, useAppStore } from "../../store";
import { theme } from "../../theme";
import { UpdateSettingSection } from "./UpdateSettingSection";

ensureUiHarness();

const seedUpdater = (updater: Partial<UpdaterState>) => {
  produceAppState((draft) => {
    draft.updater = { ...INITIAL_UPDATER_STATE, ...updater };
  });
};

describe("UpdateSettingSection status line", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useAppStore.setState(INITIAL_APP_STATE, true);
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    useAppStore.setState(INITIAL_APP_STATE, true);
    container.remove();
  });

  const renderRow = async (updater: Partial<UpdaterState>) => {
    seedUpdater({ availableVersion: "0.1.7", ...updater });
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en" },
            createElement(
              MemoryRouter,
              null,
              createElement(UpdateSettingSection),
            ),
          ),
        ),
      );
    });
    return document.body.textContent ?? "";
  };

  it("says a downloaded update waits for an idle app instead of calling it an install", async () => {
    const text = await renderRow({ status: "awaitingInstall" });

    expect(text).toContain(
      "Update downloaded. It installs once the app is idle.",
    );
    expect(text).not.toContain("Installing update...");
  });

  it("says a transfer is downloading while it moves", async () => {
    const text = await renderRow({ status: "downloading" });

    expect(text).toContain("Downloading update...");
    expect(text).not.toContain("It installs once the app is idle");
  });

  it("says an install is running once it starts", async () => {
    const text = await renderRow({ status: "installing" });

    expect(text).toContain("Installing update...");
    expect(text).not.toContain("It installs once the app is idle");
  });
});

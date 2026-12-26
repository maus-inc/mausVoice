// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { ThemeProvider } from "@mui/material";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { theme } from "../../../theme";
import { INITIAL_APP_STATE } from "../../../state/app.state";
import { getAppState, setAppState } from "../../../store";
import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import en from "../../../i18n/locales/en.json";
import PrivacyDataSettingsPage from "./PrivacyDataSettingsPage";

const { saveKeyterms } = vi.hoisted(() => ({
  saveKeyterms: vi.fn(async () => {}),
}));
vi.mock("../../../actions/user.actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../actions/user.actions")>()),
  setElevenLabsKeytermsEnabled: saveKeyterms,
}));

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

describe("PrivacyDataSettingsPage backup rows", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () =>
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(
            ThemeProvider,
            { theme },
            createElement(
              IntlProvider,
              { locale: "en", messages: en },
              createElement(PrivacyDataSettingsPage),
            ),
          ),
        ),
      );
    });

  const row = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(title),
    );

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers both halves of the portable profile flow", () => {
    render();

    expect(container.textContent).toContain("Backup and restore");
    expect(row("Create a backup")).toBeDefined();
    expect(row("Restore from a backup")).toBeDefined();
  });

  it("points the backup row outward and the restore row inward", () => {
    render();

    expect(
      row("Create a backup")?.querySelector(".lucide-hard-drive-upload"),
    ).not.toBeNull();
    expect(
      row("Restore from a backup")?.querySelector(
        ".lucide-hard-drive-download",
      ),
    ).not.toBeNull();
  });

  it("opens the create dialog from its row", () => {
    render();
    act(() => {
      (row("Create a backup") as HTMLElement).click();
    });
    expect(getAppState().settings.createBackupDialogOpen).toBe(true);
  });

  it("opens the restore dialog from its row", () => {
    render();
    act(() => {
      (row("Restore from a backup") as HTMLElement).click();
    });
    expect(getAppState().settings.restoreBackupDialogOpen).toBe(true);
  });

  it("requires consent and does not save when the keyterms warning is cancelled", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    const key = {
      id: "synthetic",
      name: "Synthetic",
      provider: "elevenlabs" as const,
      createdAt: "2026-01-01T00:00:00Z",
      keyFull: "synthetic-not-a-key",
    };
    state.apiKeyById[key.id] = key;
    state.settings.apiKeys = [key];
    state.settings.apiKeysStatus = "success";
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = key.id;
    setAppState(state, true);
    saveKeyterms.mockClear();
    render();
    const toggle = container.querySelector<HTMLInputElement>(
      '[role="switch"][aria-labelledby="setting-elevenlabs_keyterms-label"]',
    )!;
    expect(toggle).toBeTruthy();
    act(() => {
      toggle.focus();
      toggle.click();
    });
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("20% surcharge");
    expect(toggle.checked).toBe(false);
    expect(saveKeyterms).not.toHaveBeenCalled();
    const cancel = [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Cancel",
    )!;
    act(() => cancel.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(saveKeyterms).not.toHaveBeenCalled();
    expect(toggle.checked).toBe(false);
    act(() => toggle.click());
    dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const confirm = [...dialog.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Enable with 20% surcharge"),
    )!;
    await act(async () => confirm.click());
    expect(saveKeyterms).toHaveBeenCalledOnce();
    expect(saveKeyterms).toHaveBeenCalledWith(true);
  });
});

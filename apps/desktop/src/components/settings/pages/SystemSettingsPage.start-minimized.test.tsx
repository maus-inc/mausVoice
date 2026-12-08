// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setStartMinimized: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

// Partial: the page also reads `createDefaultPreferences` from this module, and
// only the two writes it can fire need neutralising.
vi.mock("../../../actions/user.actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../actions/user.actions")>();
  return {
    ...actual,
    setAlwaysRequestAdminOnStartup: vi.fn(async () => {}),
    setIgnoreUpdateDialog: vi.fn(async () => {}),
  };
});

vi.mock("../../../actions/user-settings.actions", () => ({
  setStartMinimized: (...args: unknown[]) => mocks.setStartMinimized(...args),
}));

vi.mock("../UpdateSettingSection", () => ({
  UpdateSettingSection: () => null,
}));
vi.mock("../UpdateChannelSetting", () => ({
  UpdateChannelSetting: () => null,
}));

import { createDefaultPreferences } from "../../../actions/user.actions";
import { INITIAL_APP_STATE } from "../../../state/app.state";
import { setAppState } from "../../../store";
import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import en from "../../../i18n/locales/en.json";
import SystemSettingsPage from "./SystemSettingsPage";

ensureUiHarness();

/**
 * Start minimized is a persisted preference, not renderer-only state: the
 * native startup path reads it before this page can render. The switch
 * therefore has to reflect what was stored and write through the same
 * preference action the rest of the page uses, and it has to stay independent
 * of operating-system auto-launch, which is a different switch on the same
 * card.
 */
describe("SystemSettingsPage start minimized", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () => {
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            MemoryRouter,
            { initialEntries: ["/dashboard/settings/system"] },
            createElement(SystemSettingsPage),
          ),
        ),
      );
    });
  };

  /**
   * The switch a row owns, found by the accessible name the row gives it.
   * Every toggle row shares one shape, so the label is the only thing that
   * tells two switches on the same card apart.
   */
  const rowSwitch = (label: string): HTMLInputElement => {
    const inputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[role="switch"]'),
    );
    const match = inputs.find((input) => {
      const labelledBy = input.getAttribute("aria-labelledby");
      if (!labelledBy) return false;
      const title = container.querySelector(`#${labelledBy}`)?.textContent;
      return title?.trim() === label;
    });
    if (!match) {
      throw new Error(`no switch labelled "${label}"`);
    }
    return match;
  };

  beforeEach(() => {
    mocks.setStartMinimized.mockReset().mockResolvedValue(undefined);
    setAppState({
      ...INITIAL_APP_STATE,
      userPrefs: { ...createDefaultPreferences(), startMinimized: true },
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("reflects the stored preference", () => {
    render();
    expect(rowSwitch("Start minimized").checked).toBe(true);
  });

  it("writes the value the switch reports", () => {
    render();
    const toggle = rowSwitch("Start minimized");
    act(() => toggle.click());
    expect(mocks.setStartMinimized).toHaveBeenCalledWith(false);
  });

  it("stays independent of start on system startup", () => {
    render();
    const minimized = rowSwitch("Start minimized");
    const autoLaunch = rowSwitch("Start on system startup");
    expect(minimized).not.toBe(autoLaunch);
    // Auto-launch is off in this state and the minimized switch still reads on:
    // one setting must not imply the other.
    expect(autoLaunch.checked).toBe(false);
    expect(minimized.checked).toBe(true);
  });

  it("refuses the setting when the tray icon is hidden", () => {
    // The tray icon is the only way back in, so the native startup path shows
    // the dashboard instead. The row has to say that rather than accept a
    // switch position that will not be honoured.
    setAppState({
      ...INITIAL_APP_STATE,
      userPrefs: {
        ...createDefaultPreferences(),
        startMinimized: false,
        menuBarIconHidden: true,
      },
    });
    render();
    const toggle = rowSwitch("Start minimized");
    expect(toggle.disabled).toBe(true);
    expect(container.textContent).toContain(
      "Show the menu bar icon in Appearance",
    );
    expect(container.textContent).not.toContain(
      "Start mausVoice with the dashboard hidden",
    );
  });
});

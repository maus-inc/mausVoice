// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

const mocks = vi.hoisted(() => ({
  listMicrophones: vi.fn(),
  getUserPreferences: vi.fn(() => Promise.resolve(null)),
  setUserPreferences: vi.fn((preferences: unknown) =>
    Promise.resolve(preferences),
  ),
  logger: {
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
    stopwatch: vi.fn((_label: string, operation: () => Promise<unknown>) =>
      operation(),
    ),
  },
}));
vi.mock("@maus-inc/desktop-native-apis", () => ({
  commands: { listMicrophones: mocks.listMicrophones },
}));
vi.mock("../../actions/app.actions", () => ({ showErrorSnackbar: vi.fn() }));
vi.mock("../../repos", () => ({
  getUserPreferencesRepo: () => ({
    getUserPreferences: mocks.getUserPreferences,
    setUserPreferences: mocks.setUserPreferences,
  }),
  getUserRepo: () => ({ getMyUser: vi.fn(), setMyUser: vi.fn() }),
}));
vi.mock("../../utils/log.utils", () => ({ getLogger: () => mocks.logger }));
vi.mock("../microphone/MicrophoneTester", () => ({
  MicrophoneTester: () => createElement("div", { "data-testid": "tester" }),
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import en from "../../i18n/locales/en.json";
import { theme } from "../../theme";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";
import { MicrophoneDialog } from "./MicrophoneDialog";

ensureUiHarness();
const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  resetState();
  mocks.listMicrophones
    .mockReset()
    .mockRejectedValueOnce(new Error("private native device details"))
    .mockResolvedValueOnce([
      {
        label: "USB microphone",
        isDefault: false,
        caution: false,
        bluetooth: false,
      },
    ]);
  mocks.getUserPreferences.mockReset().mockResolvedValue(null);
  mocks.setUserPreferences
    .mockReset()
    .mockImplementation((preferences) => Promise.resolve(preferences));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  produceAppState((draft) => {
    draft.settings.microphoneDialogOpen = true;
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetState();
});

it("uses the labelled native-device selector in the settings dialog and saves its choice", async () => {
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={en} onError={() => undefined}>
        <ThemeProvider theme={theme}>
          <MicrophoneDialog />
        </ThemeProvider>
      </IntlProvider>,
    );
  });
  await act(async () => {
    await vi.waitFor(() =>
      expect(mocks.listMicrophones).toHaveBeenCalledOnce(),
    );
  });

  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();
  await act(async () => {
    await vi.waitFor(() =>
      expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain(
        "Unable to fetch microphones. Please try again.",
      ),
    );
  });
  expect(dialog?.textContent).not.toContain("private native device details");
  const refresh = [
    ...dialog!.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent === "Refresh devices");
  expect(refresh).toBeDefined();
  await act(async () => refresh!.click());
  await act(async () => {
    await vi.waitFor(() =>
      expect(mocks.listMicrophones).toHaveBeenCalledTimes(2),
    );
    await vi.waitFor(() =>
      expect(dialog?.querySelector('[role="alert"]')).toBeNull(),
    );
  });

  const combobox = dialog?.querySelector<HTMLElement>('[role="combobox"]');
  expect(combobox).not.toBeNull();
  expect(combobox?.getAttribute("aria-labelledby")).toBe(
    "microphone-select-label",
  );
  expect(dialog?.querySelector("#microphone-select-label")?.textContent).toBe(
    "Microphone",
  );

  await act(async () => {
    combobox!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((candidate) => candidate.textContent?.includes("USB microphone"));
  expect(option).toBeDefined();
  await act(async () =>
    option!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  await act(async () => {
    await vi.waitFor(() =>
      expect(combobox?.getAttribute("aria-expanded")).toBe("false"),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(combobox));
  });
  expect(document.body.querySelector('[role="dialog"]')).toBe(dialog);

  await act(async () => {
    combobox!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  const reopenedOption = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((candidate) => candidate.textContent?.includes("USB microphone"));
  expect(reopenedOption).toBeDefined();
  await act(async () => reopenedOption!.click());

  const save = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.includes("Save changes"),
  );
  expect(save?.disabled).toBe(false);
  await act(async () => save?.click());
  await act(async () => {
    await vi.waitFor(() =>
      expect(mocks.setUserPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ preferredMicrophone: "USB microphone" }),
        expect.anything(),
      ),
    );
  });
});

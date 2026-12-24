// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

const mocks = vi.hoisted(() => ({
  listMicrophones: vi.fn(),
  goToOnboardingPage: vi.fn(),
  setOnboardingPreferredMicrophone: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock("@maus-inc/desktop-native-apis", () => ({
  commands: { listMicrophones: mocks.listMicrophones },
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: mocks.invoke,
}));
vi.mock("../../actions/onboarding.actions", () => ({
  goToOnboardingPage: mocks.goToOnboardingPage,
  setOnboardingPreferredMicrophone: mocks.setOnboardingPreferredMicrophone,
}));
vi.mock("../../utils/analytics.utils", () => ({ trackButtonClick: vi.fn() }));
vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({ warning: vi.fn(), verbose: vi.fn() }),
}));
vi.mock("../common/AudioWaveform", () => ({ AudioWaveform: () => null }));
vi.mock("./OnboardingCommon", () => ({
  BackButton: () => null,
  DualPaneLayout: ({
    left,
    right,
    stackAtNarrow,
  }: {
    left: React.ReactNode;
    right: React.ReactNode;
    stackAtNarrow?: boolean;
  }) => (
    <div data-stack-at-narrow={stackAtNarrow ? "true" : undefined}>
      {left}
      {right}
    </div>
  ),
  OnboardingFormLayout: ({ children }: { children: React.ReactNode }) =>
    children,
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import en from "../../i18n/locales/en.json";
import { theme } from "../../theme";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { MicCheckForm } from "./MicCheckForm";

ensureUiHarness();
let root: Root;
let container: HTMLDivElement;
let originalMedia: PropertyDescriptor | undefined;
const render = async () => {
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={en} onError={() => undefined}>
        <ThemeProvider theme={theme}>
          <MicCheckForm />
        </ThemeProvider>
      </IntlProvider>,
    );
  });
};

beforeEach(() => {
  // Treat the global capture as already active so this test isolates the
  // selector disclosure and does not start a recording in the browser test.
  setAppState(
    { ...structuredClone(INITIAL_APP_STATE), overlayPhase: "recording" },
    true,
  );
  mocks.listMicrophones.mockReset().mockResolvedValue([
    {
      label: "USB microphone",
      isDefault: true,
      caution: false,
      bluetooth: false,
    },
    {
      label: "Virtual microphone",
      isDefault: false,
      caution: true,
      bluetooth: false,
    },
  ]);
  mocks.goToOnboardingPage.mockReset();
  mocks.setOnboardingPreferredMicrophone.mockReset();
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  originalMedia = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: new EventTarget(),
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  if (originalMedia) {
    Object.defineProperty(navigator, "mediaDevices", originalMedia);
  } else {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it("connects the real microphone selector to the onboarding disclosure and return action", async () => {
  await render();

  expect(
    container.querySelector("[data-stack-at-narrow='true']"),
  ).not.toBeNull();
  const prompt = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent === "Try another mic");
  expect(prompt).toBeDefined();
  expect(prompt?.getAttribute("aria-expanded")).toBe("false");
  const panel = container.querySelector<HTMLElement>(
    "#onboarding-microphone-picker",
  );
  expect(panel?.hidden).toBe(true);

  await act(async () => {
    prompt!.focus();
    prompt!.click();
  });
  await act(async () => {
    await vi.waitFor(() =>
      expect(prompt?.getAttribute("aria-expanded")).toBe("true"),
    );
    await vi.waitFor(() => expect(panel?.hidden).toBe(false));
    await vi.waitFor(() =>
      expect(panel?.querySelector('[role="combobox"]')).not.toBeNull(),
    );
    await vi.waitFor(() =>
      expect(mocks.listMicrophones).toHaveBeenCalledOnce(),
    );
  });

  const combobox = panel!.querySelector<HTMLElement>('[role="combobox"]')!;
  expect(combobox.getAttribute("aria-labelledby")).toBe(
    "microphone-select-label",
  );
  expect(panel?.querySelector("#microphone-select-label")?.textContent).toBe(
    "Microphone",
  );
  expect(panel?.textContent).toContain("Refresh devices");
  expect(container.textContent).toContain("Choose a different microphone");
  expect(
    panel!.compareDocumentPosition(prompt!) & Node.DOCUMENT_POSITION_PRECEDING,
  ).not.toBe(0);

  await act(async () => {
    combobox.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  const activeOption = document.activeElement as HTMLElement;
  expect(activeOption.textContent).toContain("Automatic");
  await act(async () => {
    activeOption.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
  });
  expect(document.activeElement?.textContent).toContain("USB microphone");
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
  });
  expect(document.activeElement?.textContent).toContain("Virtual microphone");
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  expect(mocks.setOnboardingPreferredMicrophone).toHaveBeenCalledWith(
    "Virtual microphone",
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  expect(document.activeElement).toBe(combobox);
  expect(container.querySelector('[role="dialog"]')).toBeNull();

  const useThisMic = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent?.includes("Use this mic"));
  expect(useThisMic).toBeDefined();
  await act(async () => {
    useThisMic!.focus();
    useThisMic!.click();
  });
  await act(async () => {
    await vi.waitFor(() => expect(panel?.hidden).toBe(true));
    await vi.waitFor(() =>
      expect(prompt?.getAttribute("aria-expanded")).toBe("false"),
    );
  });
  expect(document.activeElement).toBe(prompt);
  expect(container.textContent).toContain(
    "Do the waves respond to your voice?",
  );
});

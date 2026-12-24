// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { PreferredMicrophoneSection } from "./PreferredMicrophoneSection";

const mocks = vi.hoisted(() => ({ listMicrophones: vi.fn() }));
vi.mock("@maus-inc/desktop-native-apis", () => ({
  commands: { listMicrophones: mocks.listMicrophones },
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  mocks.listMicrophones.mockReset().mockResolvedValue([
    {
      label: "USB microphone",
      isDefault: false,
      caution: false,
      bluetooth: false,
    },
  ]);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("wires the settings picker to draft selection and disables it while saving", async () => {
  const onSelect = vi.fn();
  const onDevicesKnown = vi.fn();
  const render = async (saving: boolean) => {
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={en} onError={() => undefined}>
          <PreferredMicrophoneSection
            selected={null}
            saving={saving}
            onSelect={onSelect}
            onDevicesKnown={onDevicesKnown}
          />
        </IntlProvider>,
      );
    });
  };

  await render(false);
  const combobox = container.querySelector<HTMLElement>('[role="combobox"]');
  expect(combobox).not.toBeNull();
  expect(combobox?.getAttribute("aria-labelledby")).toBe(
    "microphone-select-label",
  );
  expect(container.querySelector("#microphone-select-label")?.textContent).toBe(
    "Microphone",
  );
  expect(onDevicesKnown).toHaveBeenLastCalledWith([
    expect.objectContaining({
      value: "USB microphone",
      label: "USB microphone",
    }),
  ]);

  await act(async () => {
    combobox!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  const option = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((candidate) => candidate.textContent?.includes("USB microphone"));
  expect(option).toBeDefined();
  await act(async () => {
    option!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await act(async () => {
    await vi.waitFor(() =>
      expect(combobox?.getAttribute("aria-expanded")).toBe("false"),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(combobox));
  });

  await act(async () => {
    combobox!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  const reopenedOption = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((candidate) => candidate.textContent?.includes("USB microphone"));
  expect(reopenedOption).toBeDefined();
  await act(async () => reopenedOption!.click());
  expect(onSelect).toHaveBeenCalledWith("USB microphone");

  await render(true);
  expect(
    container
      .querySelector<HTMLElement>('[role="combobox"]')
      ?.getAttribute("aria-disabled"),
  ).toBe("true");
  const refresh = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent === "Refresh devices");
  expect(refresh?.disabled).toBe(true);
});

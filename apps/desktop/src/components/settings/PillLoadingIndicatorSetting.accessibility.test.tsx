// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import en from "../../i18n/locales/en.json";
import zhCN from "../../i18n/locales/zh-CN.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { SettingGroup } from "./SettingRow";
import { PillLoadingIndicatorSetting } from "./PillLoadingIndicatorSetting";

const { setPillLoadingIndicatorMock, motion } = vi.hoisted(() => ({
  setPillLoadingIndicatorMock: vi.fn(() => Promise.resolve()),
  motion: { reduce: false },
}));

vi.mock("../../actions/user.actions", () => ({
  setPillLoadingIndicator: setPillLoadingIndicatorMock,
}));

vi.mock("framer-motion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("framer-motion")>()),
  useReducedMotion: () => motion.reduce,
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  setPillLoadingIndicatorMock.mockClear();
  motion.reduce = false;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const renderSetting = (
  locale: string = "en",
  messages: Record<string, string> = en,
) =>
  act(() =>
    root.render(
      createElement(
        IntlProvider,
        { locale, messages },
        <SettingGroup title="Pill">
          <PillLoadingIndicatorSetting />
        </SettingGroup>,
      ),
    ),
  );

const trigger = () =>
  host.querySelector<HTMLElement>('[role="combobox"]') as HTMLElement;

const openMenu = () => {
  act(() => {
    trigger().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  expect(
    document.querySelector('[role="listbox"]')?.getAttribute("aria-label"),
  ).toBe(trigger().getAttribute("aria-label"));
};

const menuOptions = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));

const chooseOption = (label: string) => {
  openMenu();
  const option = menuOptions().find(
    (item) => item.getAttribute("aria-label") === label,
  );
  expect(option).toBeDefined();
  act(() => {
    option?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

it("labels the loading indicator as a heading with a named dropdown", () => {
  renderSetting();

  expect(host.querySelector("h3")?.textContent).toBe("Pill loading indicator");
  expect(trigger()).not.toBeNull();
  expect(trigger().getAttribute("aria-label") ?? "").toContain(
    "Loading indicator",
  );
  expect(host.querySelector('[role="tablist"]')).toBeNull();
});

it("offers the five styles in the menu with their new names", () => {
  renderSetting();
  openMenu();

  expect(menuOptions().map((item) => item.getAttribute("aria-label"))).toEqual([
    "Verbatim",
    "Circular",
    "Circular only",
    "Text only",
    "Moving line",
  ]);
});

it("shows a decorative placeholder beside every option in the menu", () => {
  renderSetting();
  openMenu();

  const options = menuOptions();
  expect(options).toHaveLength(5);
  for (const option of options) {
    const preview = option.querySelector("img");
    expect(preview).not.toBeNull();
    expect(preview?.getAttribute("alt")).toBe("");
    expect(preview?.getAttribute("aria-hidden")).toBe("true");
  }
});

it("shows the static poster beside every option when reduced motion is on", () => {
  motion.reduce = true;
  renderSetting();
  openMenu();

  const srcs = menuOptions().map((item) => item.querySelector("img")?.src);
  expect(srcs).toHaveLength(5);
  for (const src of srcs) {
    expect(src).toMatch(/-still\.png/);
    expect(src).not.toMatch(/\.webp/);
  }
});

it("shows the looping preview beside every option when reduced motion is off", () => {
  renderSetting();
  openMenu();

  const srcs = menuOptions().map((item) => item.querySelector("img")?.src);
  expect(srcs).toHaveLength(5);
  for (const src of srcs) {
    expect(src).toMatch(/\.webp/);
    expect(src).not.toMatch(/-still\.png/);
  }
});

it("shows the previews recorded in the user's language", () => {
  renderSetting("zh-CN", zhCN);
  openMenu();

  const srcs = menuOptions().map((item) => item.querySelector("img")?.src);
  expect(srcs).toHaveLength(5);
  for (const src of srcs) {
    expect(src).toMatch(/\/zh-CN\//);
  }
});

it("falls back to the English previews for an unsupported locale", () => {
  renderSetting("xx-XX", en);
  openMenu();

  const srcs = menuOptions().map((item) => item.querySelector("img")?.src);
  expect(srcs).toHaveLength(5);
  for (const src of srcs) {
    expect(src).toMatch(/\/en\//);
  }
});

it("shows Verbatim in the trigger by default when no preference is stored", () => {
  renderSetting();

  expect(trigger().textContent).toBe("Verbatim");
});

it("saves the Circular choice when the user selects it", () => {
  renderSetting();
  chooseOption("Circular");

  expect(setPillLoadingIndicatorMock).toHaveBeenCalledWith("circular");
});

it("saves the Circular only choice when the user selects it", () => {
  renderSetting();
  chooseOption("Circular only");

  expect(setPillLoadingIndicatorMock).toHaveBeenCalledWith("circular-only");
});

it("saves the Text only choice when the user selects it", () => {
  renderSetting();
  chooseOption("Text only");

  expect(setPillLoadingIndicatorMock).toHaveBeenCalledWith("text-only");
});

it("saves the Moving line choice, stored as line-only, when the user selects it", () => {
  renderSetting();
  chooseOption("Moving line");

  expect(setPillLoadingIndicatorMock).toHaveBeenCalledWith("line-only");
});

// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { SettingGroup } from "./SettingRow";
import { PillLoadingIndicatorSetting } from "./PillLoadingIndicatorSetting";

const { setPillLoadingIndicatorMock } = vi.hoisted(() => ({
  setPillLoadingIndicatorMock: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../actions/user.actions", () => ({
  setPillLoadingIndicator: setPillLoadingIndicatorMock,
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
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const renderSetting = () =>
  act(() =>
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: en },
        <SettingGroup title="Pill">
          <PillLoadingIndicatorSetting />
        </SettingGroup>,
      ),
    ),
  );

it("exposes the loading indicator as a heading with a labelled choice group", () => {
  renderSetting();

  expect(host.querySelector("h3")?.textContent).toBe("Pill loading indicator");
  const tablist = host.querySelector(
    '[role="tablist"][aria-label="Loading indicator"]',
  );
  expect(tablist).not.toBeNull();
  const labels = Array.from(
    tablist?.querySelectorAll('[role="tab"]') ?? [],
  ).map((tab) => tab.textContent);
  expect(labels).toEqual([
    "Verbatim",
    "Circular",
    "Circular only",
    "Text only",
    "Line only",
  ]);
});

it("shows a decorative placeholder beside every option", () => {
  renderSetting();

  const tabs = Array.from(host.querySelectorAll('[role="tab"]'));
  expect(tabs).toHaveLength(5);
  for (const tab of tabs) {
    const preview = tab.querySelector("img");
    expect(preview).not.toBeNull();
    expect(preview?.getAttribute("alt")).toBe("");
    expect(preview?.getAttribute("aria-hidden")).toBe("true");
  }
});

it("selects Verbatim by default when no preference is stored", () => {
  renderSetting();

  const selected = host.querySelector('[role="tab"][aria-selected="true"]');
  expect(selected?.textContent).toBe("Verbatim");
});

it("saves the Circular choice when the user selects it", () => {
  renderSetting();

  const circular = Array.from(host.querySelectorAll('[role="tab"]')).find(
    (tab) => tab.textContent === "Circular",
  ) as HTMLElement | undefined;
  expect(circular).toBeDefined();
  act(() => circular?.click());

  expect(setPillLoadingIndicatorMock).toHaveBeenCalledWith("circular");
});

it("saves the Circular only choice when the user selects it", () => {
  renderSetting();

  const circularOnly = Array.from(host.querySelectorAll('[role="tab"]')).find(
    (tab) => tab.textContent === "Circular only",
  ) as HTMLElement | undefined;
  expect(circularOnly).toBeDefined();
  act(() => circularOnly?.click());

  expect(setPillLoadingIndicatorMock).toHaveBeenCalledWith("circular-only");
});

it("saves the Text only choice when the user selects it", () => {
  renderSetting();

  const textOnly = Array.from(host.querySelectorAll('[role="tab"]')).find(
    (tab) => tab.textContent === "Text only",
  ) as HTMLElement | undefined;
  expect(textOnly).toBeDefined();
  act(() => textOnly?.click());

  expect(setPillLoadingIndicatorMock).toHaveBeenCalledWith("text-only");
});

it("saves the Line only choice when the user selects it", () => {
  renderSetting();

  const lineOnly = Array.from(host.querySelectorAll('[role="tab"]')).find(
    (tab) => tab.textContent === "Line only",
  ) as HTMLElement | undefined;
  expect(lineOnly).toBeDefined();
  act(() => lineOnly?.click());

  expect(setPillLoadingIndicatorMock).toHaveBeenCalledWith("line-only");
});

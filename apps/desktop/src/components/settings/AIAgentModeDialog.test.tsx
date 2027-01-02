// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { AIAgentModeDialog } from "./AIAgentModeDialog";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("./AIAgentModeConfiguration", () => ({
  AIAgentModeConfiguration: () => null,
}));
vi.mock("./HotkeySetting", () => ({ HotkeySetting: () => null }));
ensureUiHarness();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.agentModeDialogOpen = true;
  setAppState(state, true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <IntlProvider locale="en" messages={en}>
        <AIAgentModeDialog />
      </IntlProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

const powerSwitch = () =>
  document.querySelector<HTMLInputElement>('input[aria-label="Power mode"]')!;
const openWarning = () => {
  act(() => powerSwitch().focus());
  act(() => powerSwitch().click());
  const dialogs = [
    ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
  ];
  return dialogs.find((dialog) =>
    dialog.textContent?.includes("Enable power mode?"),
  )!;
};

it("focuses the warning heading and Escape cancels and returns focus", async () => {
  const warning = openWarning();
  expect(warning).toBeTruthy();
  const title = document.getElementById(
    warning.getAttribute("aria-labelledby") ?? "",
  );
  expect(title?.textContent).toContain("Enable power mode?");
  expect(warning.getAttribute("aria-modal")).toBe("true");
  expect(warning.getAttribute("aria-labelledby")).toBe(title?.id);
  expect(warning.hasAttribute("aria-describedby")).toBe(false);
  expect(title?.getAttribute("tabindex")).toBe("-1");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(document.activeElement).toBe(title);
  const description = warning.querySelector<HTMLElement>('[role="region"]');
  expect(description?.textContent).toContain("terminal commands");
  expect(description?.textContent).toContain("full user permissions");
  expect(description?.getAttribute("role")).toBe("region");
  expect(description?.getAttribute("tabindex")).toBe("0");
  expect(description?.getAttribute("aria-labelledby")).toBe(title?.id);
  expect(getAppState().local.powerModeEnabled).toBe(false);
  act(() =>
    warning.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(getAppState().local.powerModeEnabled).toBe(false);
  expect(document.activeElement).toBe(powerSwitch());
});

it("drops the pending confirmation when the parent is closed externally", async () => {
  const warning = openWarning();
  const confirm = [...warning.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("I understand"),
  )!;
  // Simulate the store closing before React has removed the old event target.
  act(() => {
    produceAppState((draft) => {
      draft.settings.agentModeDialogOpen = false;
    });
    confirm.click();
  });
  expect(getAppState().local.powerModeEnabled).toBe(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  act(() =>
    produceAppState((draft) => {
      draft.settings.agentModeDialogOpen = true;
    }),
  );
  const visibleDialogs = [
    ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
  ];
  expect(visibleDialogs).toHaveLength(1);
  expect(visibleDialogs[0].textContent).not.toContain("Enable power mode?");
});

it("only enables after explicit confirmation", () => {
  const warning = openWarning();
  const confirm = [...warning.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("I understand"),
  )!;
  act(() => confirm.click());
  expect(getAppState().local.powerModeEnabled).toBe(true);
  expect(powerSwitch().checked).toBe(true);
});

it("does not enable from a stale confirmation after cancellation", () => {
  const warning = openWarning();
  const buttons = [...warning.querySelectorAll("button")];
  const cancel = buttons.find((button) => button.textContent === "Cancel")!;
  const confirm = buttons.find((button) =>
    button.textContent?.includes("I understand"),
  )!;
  act(() => {
    cancel.click();
    confirm.click();
  });
  expect(getAppState().local.powerModeEnabled).toBe(false);
});

// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("../../actions/hotkey.actions", () => ({ loadHotkeys: mocks.load }));
vi.mock("../../actions/app.actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../actions/app.actions")>()),
  showConfetti: vi.fn(),
}));
vi.mock("../../utils/feature.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/feature.utils")>()),
  shouldShowFeatureReleaseDialog: () => true,
}));
vi.mock("../../utils/member.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/member.utils")>()),
  getEffectivePlan: () => "pro",
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../common/HotkeyBadge", () => ({
  HotkeyBadge: ({ keys }: { keys: string[] }) => (
    <span data-testid="hotkey-badge">{keys.join("+")}</span>
  ),
}));
vi.mock("./AIAgentModeConfiguration", () => ({
  AIAgentModeConfiguration: () => null,
}));

import { FeatureReleaseDialog } from "../dashboard/FeatureReleaseDialog";
import { AIAgentModeDialog } from "./AIAgentModeDialog";

ensureUiHarness();

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const button = (label: string) => {
  const result = [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!result) throw new Error(`Missing ${label} button`);
  return result;
};

const updateStatus = (status: "loading" | "error" | "success") =>
  act(() =>
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = status;
    }),
  );

beforeEach(() => {
  mocks.load.mockReset().mockResolvedValue(true);
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyStrategy = "listener";
  state.settings.hotkeysStatus = "loading";
  state.settings.agentModeDialogOpen = true;
  state.settings.hotkeyIds = ["agent"];
  state.hotkeyById.agent = {
    id: "agent",
    actionName: "agent-dictate",
    keys: ["KeyA"],
  };
  setAppState(state, true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it.each(["assistant", "release"] as const)(
  "%s keeps the quick editor unavailable until shortcuts load and releases an interrupted recorder",
  (surface) => {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          {surface === "assistant" ? (
            <AIAgentModeDialog />
          ) : (
            <FeatureReleaseDialog />
          )}
        </IntlProvider>,
      ),
    );
    if (surface === "release") act(() => button("Next").click());
    expect(document.body.textContent).toContain("Loading shortcuts");
    expect(document.querySelector('[role="textbox"]')).toBeNull();

    updateStatus("error");
    expect(document.body.textContent).toContain("Could not load shortcuts");
    act(() => button("Try again").click());
    expect(mocks.load).toHaveBeenCalledOnce();

    updateStatus("success");
    const recorder = document.querySelector<HTMLElement>('[role="textbox"]');
    expect(recorder).not.toBeNull();
    expect(document.body.textContent).toContain("KeyA");
    act(() => recorder?.focus());
    expect(getAppState().isRecordingHotkey).toBe(true);
    updateStatus("loading");
    expect(document.querySelector('[role="textbox"]')).toBeNull();
    expect(getAppState().isRecordingHotkey).toBe(false);
    updateStatus("success");
    expect(document.querySelector('[role="textbox"]')).not.toBeNull();
    expect(document.body.textContent).toContain("KeyA");
  },
);

it("does not show a stale shortcut on the release tutorial while it refreshes", () => {
  updateStatus("success");
  act(() =>
    root.render(
      <IntlProvider locale="en" messages={en}>
        <FeatureReleaseDialog />
      </IntlProvider>,
    ),
  );
  act(() => button("Next").click());
  act(() => button("Next").click());
  expect(
    document.querySelector('[data-testid="hotkey-badge"]')?.textContent,
  ).toBe("KeyA");
  updateStatus("loading");
  expect(document.body.textContent).toContain("Loading shortcuts");
  expect(document.querySelector('[data-testid="hotkey-badge"]')).toBeNull();
  updateStatus("error");
  expect(document.body.textContent).toContain("Could not load shortcuts");
  act(() => button("Try again").click());
  expect(mocks.load).toHaveBeenCalledOnce();
  act(() =>
    produceAppState((draft) => {
      draft.hotkeyById.agent.keys = ["KeyB"];
      draft.settings.hotkeysStatus = "success";
    }),
  );
  expect(
    document.querySelector('[data-testid="hotkey-badge"]')?.textContent,
  ).toBe("KeyB");
});

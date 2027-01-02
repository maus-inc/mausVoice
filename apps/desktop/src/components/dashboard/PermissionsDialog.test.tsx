// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
vi.mock("../../actions/user.actions", () => ({
  setGotStartedAtNow: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("../../utils/platform.utils", () => ({ getPlatform: () => "macos" }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
import { invoke } from "@tauri-apps/api/core";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import { PermissionsDialog } from "./PermissionsDialog";

ensureUiHarness();
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});
describe("permissions dialog", () => {
  it("provides a named keyboard-scrollable body and identifies both enable actions", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.permissions.microphone = {
      kind: "microphone",
      state: "restricted",
      promptShown: true,
    };
    state.permissions.accessibility = {
      kind: "accessibility",
      state: "restricted",
      promptShown: true,
    };
    setAppState(state, true);
    await act(async () =>
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/dashboard"] },
          createElement(PermissionsDialog),
        ),
      ),
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    // A group, not a region: the body takes focus so a keyboard scrolls it,
    // and naming it as a landmark would duplicate the dialog name in the
    // landmark list.
    expect(dialog.querySelector('[role="region"]')).toBeNull();
    const body = dialog.querySelector<HTMLElement>('[role="group"]');
    expect(body?.tabIndex).toBe(0);
    expect(
      document.getElementById(body!.getAttribute("aria-labelledby")!)
        ?.textContent,
    ).toBe("Permissions needed");
    const buttons = Array.from(dialog.querySelectorAll("button"));
    expect(buttons).toHaveLength(2);
    const names = buttons.map((button) =>
      button
        .getAttribute("aria-labelledby")
        ?.split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" "),
    );
    expect(names).toEqual(["Enable Microphone access", "Enable Accessibility"]);
  });

  it("requests only the chosen permission and disables it while pending", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.permissions.microphone = {
      kind: "microphone",
      state: "denied",
      promptShown: true,
    };
    state.permissions.accessibility = {
      kind: "accessibility",
      state: "denied",
      promptShown: true,
    };
    setAppState(state, true);
    let resolve!: (value: unknown) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }) as never,
    );
    await act(async () =>
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/dashboard"] },
          createElement(PermissionsDialog),
        ),
      ),
    );
    const buttons = Array.from(document.querySelectorAll("button"));
    await act(async () => buttons[0]!.click());
    expect(invoke).toHaveBeenCalledWith("request_microphone_permission");
    expect(buttons[0]?.disabled).toBe(true);
    expect(buttons[1]?.disabled).toBe(false);
    await act(async () =>
      resolve({ kind: "microphone", state: "authorized", promptShown: true }),
    );
    expect(getAppState().permissions.microphone?.state).toBe("authorized");
    expect(getAppState().permissions.accessibility?.state).toBe("denied");
    expect(buttons[0]?.disabled).toBe(true);
  });
});

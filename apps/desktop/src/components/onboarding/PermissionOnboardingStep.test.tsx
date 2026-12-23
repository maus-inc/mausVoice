// @vitest-environment jsdom
import { Mic } from "lucide-react";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});
vi.mock("../../utils/analytics.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/analytics.utils")>()),
  trackButtonClick: vi.fn(),
}));

import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import type { PermissionStatus } from "../../types/permission.types";
import { PermissionOnboardingStep } from "./PermissionOnboardingStep";

ensureUiHarness();

let container: HTMLDivElement;
let root: Root;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const findButtonByText = (label: string): HTMLButtonElement => {
  const match = Array.from(container.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes(label),
  );
  if (!match) {
    throw new Error(`Button not found: ${label}`);
  }
  return match;
};

beforeEach(() => {
  vi.clearAllMocks();
  setMatchMedia(false);
  const state = structuredClone(INITIAL_APP_STATE);
  state.permissions.microphone = {
    kind: "microphone",
    state: "not-determined",
    promptShown: false,
  };
  setAppState(state, true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("PermissionOnboardingStep concurrency", () => {
  it("blocks overlapping Allow access and Check again calls and recovers after rejection", async () => {
    const reqDeferred = deferred<PermissionStatus>();
    const requestPermission = vi.fn(() => reqDeferred.promise);
    const checkPermission = vi.fn<() => Promise<PermissionStatus>>(() =>
      Promise.resolve({
        kind: "microphone",
        state: "authorized",
        promptShown: true,
      }),
    );

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(PermissionOnboardingStep, {
            permissionKey: "microphone",
            pageKey: "micPerms",
            nextPage: "a11yPerms",
            icon: Mic,
            sectionLabel: "Microphone",
            previewEnabledLabel: "Enabled",
            previewWaitingLabel: "Waiting",
            title: "Allow microphone",
            subtitle: "Allow microphone access.",
            skipLabel: "Skip for now",
            deniedMessage: "Denied",
            restrictedMessage: "Restricted",
            errorLabel: (err) => `Error: ${err}`,
            analyticsPrefix: "onboarding_mic",
            requestPermission,
            checkPermission,
          }),
        ),
      );
    });

    const allowBtn = findButtonByText("Request permission");
    const checkBtn = findButtonByText("Check again");

    // Fire both clicks synchronously before React re-renders disabled states.
    await act(async () => {
      allowBtn.click();
      checkBtn.click();
    });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(checkPermission).toHaveBeenCalledTimes(0);

    // Reject the first request and verify the mutex releases cleanly.
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await act(async () => {
      reqDeferred.reject(new Error("boom"));
      await Promise.resolve();
    });
    consoleErrorSpy.mockRestore();
    expect(container.textContent).toContain("Error: boom");

    await act(async () => {
      checkBtn.click();
      await Promise.resolve();
    });
    expect(checkPermission).toHaveBeenCalledTimes(1);
    expect(getAppState().permissions.microphone?.state).toBe("authorized");
  });
});

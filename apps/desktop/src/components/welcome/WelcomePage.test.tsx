// @vitest-environment jsdom
import { ThemeProvider, createTheme } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  resetOnboarding: vi.fn(),
  clearGotStartedAt: vi.fn(async () => undefined),
}));

vi.mock("../../actions/onboarding.actions", () => ({
  resetOnboarding: mocks.resetOnboarding,
}));

vi.mock("../../actions/user.actions", () => ({
  clearGotStartedAt: mocks.clearGotStartedAt,
}));

vi.mock("./VectorField", () => ({ VectorField: () => null }));
vi.mock("../common/Logo", () => ({ Logo: () => null }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

import WelcomePage from "./WelcomePage";

ensureUiHarness();

describe("WelcomePage", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows a local-first welcome screen without a misleading login CTA on personal builds", async () => {
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme: createTheme({ cssVariables: true }) },
          createElement(MemoryRouter, null, createElement(WelcomePage)),
        ),
      );
    });

    expect(container.querySelector("h1")?.textContent).toBe("mausVoice");
    expect(container.textContent).toContain("Voice is your new keyboard.");
    expect(container.textContent).toContain("Get started");
    expect(container.textContent).not.toContain("I already have an account");

    const startButton = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.includes("Get started"));
    if (!startButton) throw new Error("Get started button not found");
    act(() => startButton.click());
    expect(mocks.resetOnboarding).toHaveBeenCalledTimes(1);
  });
});

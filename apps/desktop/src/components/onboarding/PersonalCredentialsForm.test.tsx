// @vitest-environment jsdom
import { ThemeProvider, createTheme } from "@mui/material";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  goToOnboardingPage: vi.fn(),
  openUrl: vi.fn(async () => undefined),
  loadApiKeys: vi.fn(async () => undefined),
  configurePersonalDefaults: vi.fn(async () => undefined),
  savePersonalDeepgramApiKey: vi.fn(async () => undefined),
  savePersonalGroqApiKey: vi.fn(async () => undefined),
  trackButtonClick: vi.fn(),
}));

vi.mock("../../actions/api-key.actions", () => ({
  loadApiKeys: mocks.loadApiKeys,
}));

vi.mock("../../actions/onboarding.actions", () => ({
  goToOnboardingPage: mocks.goToOnboardingPage,
}));

vi.mock("../../actions/personal-use.actions", () => ({
  configurePersonalDefaults: mocks.configurePersonalDefaults,
  savePersonalDeepgramApiKey: mocks.savePersonalDeepgramApiKey,
  savePersonalGroqApiKey: mocks.savePersonalGroqApiKey,
}));

vi.mock("../../utils/analytics.utils", () => ({
  trackButtonClick: mocks.trackButtonClick,
}));

vi.mock("../../utils/env.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/env.utils")>()),
  isMacOS: () => false,
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: mocks.openUrl,
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

vi.mock("./OnboardingCommon", async (importOriginal) => {
  const { createElement: create } = await import("react");
  const actual = await importOriginal<typeof import("./OnboardingCommon")>();

  return {
    OnboardingFormHeader: actual.OnboardingFormHeader,
    OnboardingContinueButton: ({
      onClick,
      disabled,
      label,
    }: {
      onClick: () => void;
      disabled?: boolean;
      label?: ReactNode;
    }) => create("button", { onClick, disabled }, label ?? "Continue"),
    BackButton: () => null,
    DualPaneLayout: ({
      left,
      right,
    }: {
      left?: ReactNode;
      right?: ReactNode;
    }) => create("div", { "data-slot": "dual-pane" }, left, right),
    OnboardingFormLayout: ({
      back,
      children,
      actions,
    }: {
      back?: ReactNode;
      children?: ReactNode;
      actions?: ReactNode;
    }) => create("div", null, back, children, actions),
  };
});

import { PersonalCredentialsForm } from "./PersonalCredentialsForm";

ensureUiHarness();

const testTheme = createTheme({
  cssVariables: true,
  components: { MuiDialog: { defaultProps: { transitionDuration: 0 } } },
});

const findButton = (
  label: string,
  scope: ParentNode = document,
): HTMLButtonElement => {
  const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!button) {
    throw new Error(`Button not found: ${label}`);
  }
  return button;
};

const findDialog = (): HTMLElement => {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error("Discard confirmation dialog was not rendered");
  return dialog;
};

const click = async (element: HTMLElement) => {
  await act(async () => {
    element.click();
  });
};

const setInputValue = (input: HTMLInputElement, value: string) => {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  act(() => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("PersonalCredentialsForm", () => {
  let container: HTMLDivElement;
  let root: Root;

  const renderForm = async () => {
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme: testTheme },
          createElement(PersonalCredentialsForm),
        ),
      );
    });
  };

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
    document.body.innerHTML = "";
  });

  it("describes Deepgram and Groq accurately with console links", async () => {
    await renderForm();

    expect(container.querySelector("h1")?.textContent).toBe(
      "Connect your API keys",
    );
    expect(container.textContent).toContain("batch transcription");
    expect(findButton("Open Deepgram console")).toBeDefined();
    expect(findButton("Open Groq console")).toBeDefined();
  });

  it("skips directly without a confirmation dialog when no unsaved key was entered", async () => {
    await renderForm();
    await click(findButton("Skip for now"));

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.goToOnboardingPage).toHaveBeenCalledWith(
      "keybindings",
      "skip",
    );
  });

  it("asks before discarding unsaved key input on skip", async () => {
    await renderForm();
    const input = container.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    if (!input) throw new Error("Password input not found");
    setInputValue(input, "dg_unsaved_test_value");

    expect(container.textContent).toContain("Ready to save");
    expect(container.textContent).not.toContain("Connected");

    await click(findButton("Skip for now"));
    const dialog = findDialog();
    expect(dialog.textContent).toContain("Skip without saving?");
    expect(mocks.goToOnboardingPage).not.toHaveBeenCalled();

    await click(findButton("Go back", dialog));
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')).toBeNull(),
    );
    expect(mocks.goToOnboardingPage).not.toHaveBeenCalled();

    await click(findButton("Skip for now"));
    await click(findButton("Skip for now", findDialog()));
    expect(mocks.goToOnboardingPage).toHaveBeenCalledWith(
      "keybindings",
      "skip",
    );
  });

  it("detects and reuses existing usable API keys without re-saving", async () => {
    produceAppState((draft) => {
      draft.apiKeyById = {
        "personal-groq": {
          id: "personal-groq",
          name: "Personal Groq",
          provider: "groq",
          createdAt: "2026-01-01T00:00:00.000Z",
          keySuffix: "…8k2m",
          keyFull: "gsk_existing",
          credentialStatus: "usable",
        },
      };
    });

    await renderForm();
    expect(container.textContent).toContain("Connected");
    await click(findButton("Keep existing keys"));

    expect(mocks.savePersonalGroqApiKey).not.toHaveBeenCalled();
    expect(mocks.configurePersonalDefaults).toHaveBeenCalledTimes(1);
    expect(mocks.goToOnboardingPage).toHaveBeenCalledWith("keybindings");
  });

  it("hides a revealed API key when switching providers via the bottom pill", async () => {
    await renderForm();
    const input = container.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    if (!input) throw new Error("Deepgram password input not found");
    setInputValue(input, "dg_secret_value");

    const showButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Show API key"]',
    );
    if (!showButton) throw new Error("Show API key button not found");
    await click(showButton);
    expect(input.type).toBe("text");

    const groqPill = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (btn) =>
        btn.textContent?.includes("Groq") &&
        !btn.textContent?.includes("Open Groq"),
    );
    if (!groqPill) throw new Error("Groq quick-switch pill not found");
    await click(groqPill);

    const switchedInput = container.querySelector<HTMLInputElement>("input");
    if (!switchedInput) throw new Error("Groq input not found");
    expect(switchedInput.type).toBe("password");
    expect(switchedInput.placeholder).toBe("gsk_...");
  });

  it("shows Ready to save when editing a provider that already has a usable key", async () => {
    produceAppState((draft) => {
      draft.apiKeyById = {
        "personal-deepgram": {
          id: "personal-deepgram",
          name: "Personal Deepgram",
          provider: "deepgram",
          createdAt: "2026-01-01T00:00:00.000Z",
          keySuffix: "…9a1b",
          keyFull: "dg_existing",
          credentialStatus: "usable",
        },
      };
    });

    await renderForm();
    expect(container.textContent).toContain("Connected");

    const input = container.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    if (!input) throw new Error("Deepgram password input not found");
    setInputValue(input, "dg_replacement");

    expect(container.textContent).toContain("Ready to save");
  });

  it("updates CredentialsWireframe aria-label across empty, unsaved, reentry, and connected states", async () => {
    await renderForm();
    const imgLabel = () =>
      container.querySelector('[role="img"]')?.getAttribute("aria-label") ?? "";

    expect(imgLabel()).toBe(
      "Add a Deepgram API key to connect directly for live streaming",
    );

    const input = container.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    if (!input) throw new Error("Deepgram password input not found");
    setInputValue(input, "dg_unsaved");
    expect(imgLabel()).toBe(
      "Unsaved API key ready to connect directly to Deepgram live streaming",
    );

    setInputValue(input, "");
    act(() => {
      produceAppState((draft) => {
        draft.apiKeyById = {
          "personal-deepgram": {
            id: "personal-deepgram",
            name: "Personal Deepgram",
            provider: "deepgram",
            createdAt: "2026-01-01T00:00:00.000Z",
            keySuffix: "…9a1b",
            keyFull: "",
            credentialStatus: "needs_reentry",
          },
        };
      });
    });
    expect(imgLabel()).toBe(
      "Stored Deepgram API key needs to be re-entered before connecting",
    );

    act(() => {
      produceAppState((draft) => {
        draft.apiKeyById["personal-deepgram"].credentialStatus = "usable";
      });
    });
    expect(imgLabel()).toBe(
      "API key stored locally connects directly to Deepgram live streaming",
    );

    const groqSwitch = Array.from(container.querySelectorAll("button")).find(
      (btn) =>
        btn.textContent?.includes("Groq") &&
        btn.textContent?.includes("Not added"),
    );
    if (!groqSwitch) throw new Error("Groq switch button not found");
    await click(groqSwitch);
    expect(imgLabel()).toBe(
      "Add a Groq API key to connect directly for batch transcription",
    );

    const groqInput = container.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    if (!groqInput) throw new Error("Groq password input not found");
    setInputValue(groqInput, "gsk_unsaved");
    expect(imgLabel()).toBe(
      "Unsaved API key ready to connect directly to Groq batch transcription",
    );

    setInputValue(groqInput, "");
    act(() => {
      produceAppState((draft) => {
        draft.apiKeyById["personal-groq"] = {
          id: "personal-groq",
          name: "Personal Groq",
          provider: "groq",
          createdAt: "2026-01-01T00:00:00.000Z",
          keySuffix: "…3c4d",
          keyFull: "",
          credentialStatus: "needs_reentry",
        };
      });
    });
    expect(imgLabel()).toBe(
      "Stored Groq API key needs to be re-entered before connecting",
    );

    act(() => {
      produceAppState((draft) => {
        draft.apiKeyById["personal-groq"].credentialStatus = "usable";
      });
    });
    expect(imgLabel()).toBe(
      "API key stored locally connects directly to Groq batch transcription",
    );
  });
});

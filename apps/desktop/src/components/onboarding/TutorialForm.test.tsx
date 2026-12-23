// @vitest-environment jsdom
import { ThemeProvider, createTheme } from "@mui/material";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";

const mocks = vi.hoisted(() => ({
  submitOnboarding: vi.fn<() => Promise<{ id: string } | null>>(async () => ({
    id: "local-user-id",
  })),
  finishOnboarding: vi.fn<() => Promise<{ id: string } | null>>(async () => ({
    id: "local-user-id",
  })),
  goToOnboardingPage: vi.fn(),
  clearOnboardingDictationOutcome: vi.fn(),
  refreshLocalTranscriptionModelStatuses: vi.fn(async () => undefined),
  selectValidLocalTranscriptionFallbackModel: vi.fn(async () => undefined),
  trackButtonClick: vi.fn(),
  trackOnboardingOutcome: vi.fn(),
}));

vi.mock("../../actions/onboarding.actions", () => ({
  submitOnboarding: mocks.submitOnboarding,
  finishOnboarding: mocks.finishOnboarding,
  goToOnboardingPage: mocks.goToOnboardingPage,
  clearOnboardingDictationOutcome: () => {
    mocks.clearOnboardingDictationOutcome();
    produceAppState((draft) => {
      draft.onboarding.lastDictationOutcome = null;
    });
  },
}));

vi.mock("../../actions/settings-local-transcription.actions", () => ({
  refreshLocalTranscriptionModelStatuses:
    mocks.refreshLocalTranscriptionModelStatuses,
  selectValidLocalTranscriptionFallbackModel:
    mocks.selectValidLocalTranscriptionFallbackModel,
}));

vi.mock("../../actions/api-key.actions", () => ({
  loadApiKeys: vi.fn(async () => undefined),
}));

vi.mock("../../utils/platform.utils", () => ({
  getPlatform: () => "macos",
}));

vi.mock("../../utils/env.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/env.utils")>()),
  isMacOS: () => true,
}));

vi.mock("../../utils/analytics.utils", () => ({
  trackButtonClick: mocks.trackButtonClick,
  trackOnboardingOutcome: mocks.trackOnboardingOutcome,
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

vi.mock("./OnboardingCommon", () => ({
  BackButton: () => null,
  DualPaneLayout: ({ left, right }: { left?: ReactNode; right?: ReactNode }) =>
    createElement("div", null, left, right),
  OnboardingFormHeader: ({ title }: { title?: ReactNode }) =>
    createElement("h1", null, title),
  OnboardingFormLayout: ({
    children,
    actions,
  }: {
    children?: ReactNode;
    actions?: ReactNode;
  }) => createElement("div", null, children, actions),
  OnboardingContinueButton: ({
    onClick,
    disabled,
    label,
  }: {
    onClick: () => void;
    disabled?: boolean;
    label?: ReactNode;
  }) => createElement("button", { onClick, disabled }, label ?? "Continue"),
}));

import { TutorialForm } from "./TutorialForm";

ensureUiHarness();

const findButton = (label: string): HTMLButtonElement => {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((candidate) => candidate.textContent?.trim() === label);
  if (!button) throw new Error(`Button not found: ${label}`);
  return button;
};

const setTextareaValue = (input: HTMLTextAreaElement, value: string) => {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  act(() => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("TutorialForm real dictation verification", () => {
  let container: HTMLDivElement;
  let root: Root;

  const renderForm = async () => {
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme: createTheme({ cssVariables: true }) },
          createElement(MemoryRouter, null, createElement(TutorialForm)),
        ),
      );
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    const state = structuredClone(INITIAL_APP_STATE);
    state.initialized = true;
    state.settings.aiTranscription.mode = "local";
    state.settings.aiTranscription.localModelManagement.modelStatusesLoaded = true;
    state.settings.aiTranscription.localModelManagement.modelStatuses.tiny = {
      model: "tiny",
      downloaded: true,
      checked: true,
      valid: true,
      fileBytes: 75_000_000,
      validationError: null,
    };
    setAppState(state, true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("does not accept manually typed text as dictation proof", async () => {
    await renderForm();
    const textarea = container.querySelector("textarea");
    if (!textarea) throw new Error("Practice textarea not found");

    setTextareaValue(textarea, "Typed manually with the keyboard");
    expect(container.textContent).toContain(
      "Typed text does not verify dictation",
    );
    expect(findButton("Finish setup").disabled).toBe(true);
    expect(mocks.finishOnboarding).not.toHaveBeenCalled();
  });

  it("verifies completion on a real dictation outcome and completes onboarding", async () => {
    await renderForm();

    act(() => {
      produceAppState((draft) => {
        draft.onboarding.lastDictationOutcome = {
          seq: 1,
          status: "completed",
          text: "Hello world from dictation",
        };
      });
    });

    expect(container.textContent).toContain("Real dictation confirmed");
    expect(findButton("Finish setup").disabled).toBe(false);

    await act(async () => {
      findButton("Finish setup").click();
      await Promise.resolve();
    });

    expect(mocks.finishOnboarding).toHaveBeenCalledWith({
      tutorialOutcome: "completed",
    });
    expect(mocks.trackOnboardingOutcome).toHaveBeenCalledWith(
      "tutorial",
      "complete",
    );
  });

  it("records skip distinctly from completion", async () => {
    await renderForm();

    await act(async () => {
      findButton("Skip tutorial").click();
      await Promise.resolve();
    });

    expect(mocks.finishOnboarding).toHaveBeenCalledWith({
      tutorialOutcome: "skipped",
    });
    expect(mocks.trackOnboardingOutcome).toHaveBeenCalledWith(
      "tutorial",
      "skip",
    );
  });

  it("shows recovery UI for empty, failed, and cancelled dictations", async () => {
    await renderForm();

    act(() => {
      produceAppState((draft) => {
        draft.onboarding.lastDictationOutcome = { seq: 1, status: "empty" };
      });
    });
    expect(container.textContent).toContain("Nothing was transcribed");

    act(() => {
      produceAppState((draft) => {
        draft.confettiCounter = 2;
        draft.onboarding.lastDictationOutcome = {
          seq: 2,
          status: "failed",
          error: "Sidecar exited",
        };
      });
    });
    expect(container.textContent).toContain("Dictation failed");
    expect(getAppState().confettiCounter).toBe(0);

    act(() => {
      produceAppState((draft) => {
        draft.onboarding.lastDictationOutcome = { seq: 3, status: "cancelled" };
      });
    });
    expect(container.textContent).toContain("Dictation was cancelled");
    expect(findButton("Finish setup").disabled).toBe(true);
  });

  it("warns when no local model is downloaded and links back to model selection", async () => {
    produceAppState((draft) => {
      draft.settings.aiTranscription.localModelManagement.modelStatuses.tiny = {
        model: "tiny",
        downloaded: false,
        checked: false,
        valid: false,
        fileBytes: null,
        validationError: null,
      };
    });
    await renderForm();

    expect(container.textContent).toContain("No local model is downloaded yet");
    act(() => findButton("Choose model").click());
    expect(mocks.goToOnboardingPage).toHaveBeenCalledWith(
      "chooseTranscription",
    );
  });

  it("re-enables controls if finishOnboarding rejects", async () => {
    mocks.finishOnboarding.mockRejectedValueOnce(new Error("Disk full"));
    await renderForm();

    await act(async () => {
      findButton("Skip tutorial").click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Disk full");
    expect(findButton("Skip tutorial").disabled).toBe(false);
    expect(getAppState().onboarding.dictationOverrideEnabled).toBe(true);
  });

  it("shows Listening and Transcribing status while re-recording after verification", async () => {
    await renderForm();

    act(() => {
      produceAppState((draft) => {
        draft.onboarding.lastDictationOutcome = {
          seq: 1,
          status: "completed",
          text: "hello world",
        };
      });
    });
    expect(container.textContent).toContain("Verified");

    act(() => {
      produceAppState((draft) => {
        draft.overlayPhase = "recording";
      });
    });
    expect(container.textContent).toContain("Listening");
    expect(container.textContent).not.toContain("Dictation confirmed");

    act(() => {
      produceAppState((draft) => {
        draft.overlayPhase = "loading";
      });
    });
    expect(container.textContent).toContain("Transcribing");
    expect(container.textContent).not.toContain("Dictation confirmed");
  });

  it("keeps Skip and Finish disabled until initial submit succeeds, and disables Retry while finishing", async () => {
    let resolveRetry!: (value: { id: string } | null) => void;
    let resolveFinish!: (value: { id: string } | null) => void;
    mocks.submitOnboarding.mockResolvedValueOnce(null);
    await renderForm();

    expect(container.textContent).toContain("Retry");
    expect(findButton("Skip tutorial").disabled).toBe(true);
    expect(findButton("Finish setup").disabled).toBe(true);
    expect(findButton("Retry").disabled).toBe(false);

    mocks.submitOnboarding.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRetry = resolve;
        }),
    );

    await act(async () => {
      findButton("Retry").click();
      await Promise.resolve();
    });
    expect(findButton("Skip tutorial").disabled).toBe(true);
    expect(findButton("Finish setup").disabled).toBe(true);

    await act(async () => {
      resolveRetry(null);
      await Promise.resolve();
    });
    expect(findButton("Skip tutorial").disabled).toBe(true);
    expect(findButton("Finish setup").disabled).toBe(true);

    mocks.submitOnboarding.mockResolvedValueOnce({ id: "local-user-id" });
    await act(async () => {
      findButton("Retry").click();
      await Promise.resolve();
    });
    expect(findButton("Skip tutorial").disabled).toBe(false);

    mocks.finishOnboarding.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFinish = resolve;
        }),
    );
    await act(async () => {
      findButton("Skip tutorial").click();
      await Promise.resolve();
    });
    expect(findButton("Skip tutorial").disabled).toBe(true);

    await act(async () => {
      resolveFinish(null);
      await Promise.resolve();
    });
  });

  it("reports missing selected local model even when another model is downloaded and triggers fallback", async () => {
    mocks.selectValidLocalTranscriptionFallbackModel.mockClear();
    produceAppState((draft) => {
      draft.settings.aiTranscription.modelSize = "medium";
      draft.settings.aiTranscription.localModelManagement.modelStatusesLoaded = true;
      draft.settings.aiTranscription.localModelManagement.modelStatuses.tiny = {
        model: "tiny",
        downloaded: true,
        checked: true,
        valid: true,
        fileBytes: 75_000_000,
        validationError: null,
      };
      draft.settings.aiTranscription.localModelManagement.modelStatuses.medium =
        {
          model: "medium",
          downloaded: false,
          checked: true,
          valid: false,
          fileBytes: null,
          validationError: null,
        };
    });
    await renderForm();

    expect(container.textContent).toContain("No local model is downloaded yet");
    expect(
      mocks.selectValidLocalTranscriptionFallbackModel,
    ).toHaveBeenCalledTimes(1);
  });
});

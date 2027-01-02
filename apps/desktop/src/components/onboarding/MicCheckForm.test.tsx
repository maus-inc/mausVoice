// @vitest-environment jsdom
import { act, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";
import { resetNativeRecordingSession } from "../../utils/native-recording-session";
import { setOnboardingPreferredMicrophone } from "../../actions/onboarding.actions";
import { MicCheckForm } from "./MicCheckForm";

const { invoke, state } = vi.hoisted(() => ({
  invoke:
    vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  state: {
    onboarding: { preferredMicrophone: "first", didSignUpWithAccount: false },
    overlayPhase: "idle",
    audioLevels: [0.5],
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
}));
vi.mock("../../store", () => ({
  getAppState: () => state,
  produceAppState: vi.fn(),
  useAppStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock("../../actions/onboarding.actions", () => ({
  goToOnboardingPage: vi.fn(),
  setOnboardingPreferredMicrophone: vi.fn(),
}));
vi.mock("../../utils/analytics.utils", () => ({ trackButtonClick: vi.fn() }));
vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({ warning: vi.fn(), verbose: vi.fn() }),
}));
vi.mock("../common/AudioWaveform", () => ({ AudioWaveform: () => null }));
vi.mock("../microphone/MicrophoneSelector", () => ({
  MicrophoneSelector: ({
    value,
    onChange,
  }: {
    value: string | null;
    onChange: (value: string | null) => void;
  }) => (
    <button
      data-testid="microphone-selector-fixture"
      data-value={value ?? "automatic"}
      onClick={() => onChange("second")}
    >
      Choose second microphone
    </button>
  ),
}));
vi.mock("./OnboardingCommon", () => ({
  BackButton: () => null,
  DualPaneLayout: ({ left, right }: { left: ReactNode; right: ReactNode }) => (
    <>
      {left}
      {right}
    </>
  ),
  OnboardingFormLayout: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("react-intl", () => ({
  FormattedMessage: ({ defaultMessage }: { defaultMessage: string }) =>
    defaultMessage,
}));

ensureUiHarness();
let root: Root;
let container: HTMLDivElement;
const flush = (action: () => void) =>
  act(() => {
    action();
    return Promise.resolve();
  });
const render = () =>
  flush(() => {
    root.render(
      <StrictMode>
        <MicCheckForm />
      </StrictMode>,
    );
  });

beforeEach(() => {
  resetNativeRecordingSession();
  invoke.mockReset();
  state.overlayPhase = "idle";
  state.onboarding.preferredMicrophone = "first";
  vi.mocked(setOnboardingPreferredMicrophone).mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await flush(() => root.unmount());
  container.remove();
});

describe("onboarding microphone selection", () => {
  it("opens the selector, persists its choice, and returns to the recording prompt", async () => {
    // Keep the capture hook blocked so this test isolates the picker handoff.
    state.overlayPhase = "recording";
    await render();

    const tryAnother = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try another mic",
    );
    expect(tryAnother).toBeDefined();
    await flush(() => {
      tryAnother!.focus();
      tryAnother!.click();
    });

    expect(document.activeElement).toBe(tryAnother);
    expect(tryAnother?.getAttribute("aria-expanded")).toBe("true");
    expect(tryAnother?.textContent).toBe("Back");
    const selector = container.querySelector<HTMLButtonElement>(
      '[data-testid="microphone-selector-fixture"]',
    );
    expect(selector?.dataset.value).toBe("first");
    await flush(() => tryAnother!.click());
    expect(tryAnother?.getAttribute("aria-expanded")).toBe("false");
    expect(
      container.querySelector<HTMLElement>("#onboarding-microphone-picker")
        ?.hidden,
    ).toBe(true);
    expect(document.activeElement).toBe(tryAnother);
    await flush(() => tryAnother!.click());
    expect(tryAnother?.getAttribute("aria-expanded")).toBe("true");
    const reopenedSelector = container.querySelector<HTMLButtonElement>(
      '[data-testid="microphone-selector-fixture"]',
    );
    expect(reopenedSelector?.dataset.value).toBe("first");
    const useThisMic = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Use this mic",
    );
    expect(useThisMic).toBeDefined();
    expect(
      tryAnother!.compareDocumentPosition(reopenedSelector!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      reopenedSelector!.compareDocumentPosition(useThisMic!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    await flush(() => reopenedSelector!.click());
    expect(setOnboardingPreferredMicrophone).toHaveBeenCalledWith("second");
    await flush(() => {
      useThisMic!.focus();
      useThisMic!.click();
    });
    expect(
      container.querySelector('[data-testid="microphone-selector-fixture"]'),
    ).toBeNull();
    const returnedPrompt = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Try another mic",
    );
    expect(returnedPrompt).toBe(tryAnother);
    expect(returnedPrompt?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(returnedPrompt);
  });
});

describe("Mic Check capture ownership", () => {
  it("discards only its late admission without opening after unmount", async () => {
    let admit!: (generation: number) => void;
    invoke.mockImplementation((cmd) =>
      cmd === "recording_generation"
        ? new Promise<number>((resolve) => {
            admit = resolve;
          })
        : Promise.resolve(),
    );
    await render();
    const owner = invoke.mock.calls[0]?.[1]?.ownerId;
    expect(typeof owner).toBe("string");
    await flush(() => root.render(null));
    await flush(() => admit(7));
    expect(invoke.mock.calls).toEqual([
      ["recording_generation", { ownerId: owner }],
      ["discard_recording", { ownerId: owner, generation: 7 }],
    ]);
    expect(state.audioLevels).toEqual([0.5]);
  });

  it("invalidates pending admission as soon as local-data clear is requested", async () => {
    let admit!: (generation: number) => void;
    invoke.mockImplementation((cmd) =>
      cmd === "recording_generation"
        ? new Promise<number>((resolve) => {
            admit = resolve;
          })
        : Promise.resolve(),
    );
    await render();
    const owner = invoke.mock.calls[0]?.[1]?.ownerId;
    await act(async () => {
      const clearing = beginLocalDataClear();
      admit(3);
      const release = await clearing;
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      release();
    });
    expect(invoke.mock.calls).toEqual([
      ["recording_generation", { ownerId: owner }],
      ["discard_recording", { ownerId: owner, generation: 3 }],
    ]);
  });
});

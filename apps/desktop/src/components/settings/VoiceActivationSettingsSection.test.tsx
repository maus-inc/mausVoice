// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

vi.mock("../../actions/voice-activation.actions", () => ({
  clearVoiceActivationSamples: vi.fn(async () => {}),
  deleteVoiceActivationSample: vi.fn(async () => {}),
  getVoiceActivationModelStatus: vi.fn(async () => ({
    downloaded: true,
    valid: true,
  })),
  getVoiceActivationStatus: vi.fn(async () => "Armed"),
  loadVoiceActivationSampleAudio: vi.fn(async () => ""),
  recordVoiceActivationSample: vi.fn(async () => ({
    id: null,
    heard: "",
  })),
  replaceVoiceActivationSample: vi.fn(async () => {}),
  resetVoiceActivationPhrases: vi.fn(async () => {}),
  retagVoiceActivationSamples: vi.fn(async () => {}),
  setVoiceActivationAudibleFeedback: vi.fn(async () => {}),
  setVoiceActivationEnabled: vi.fn(async () => true),
  setVoiceActivationPhrases: vi.fn(async () => {}),
  setVoiceActivationRetainSamples: vi.fn(async () => {}),
  setVoiceActivationSensitivity: vi.fn(async () => {}),
  setVoiceActivationVisualFeedback: vi.fn(async () => {}),
  testVoiceActivationPhrase: vi.fn(async () => ({
    detected: true,
    heard: "hey maus",
  })),
}));

import { setVoiceActivationPhrases } from "../../actions/voice-activation.actions";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { VoiceActivationSettingsSection } from "./VoiceActivationSettingsSection";

ensureUiHarness();

const LOCAL_UID = "local-user";

const basePrefs = {
  userId: LOCAL_UID,
  voiceActivationEnabled: false,
  voiceActivationStartPhrase: "Hey Maus",
  voiceActivationStopPhrase: "Stop listening",
  voiceActivationSamples: "[]",
};

describe("VoiceActivationSettingsSection", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () => {
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            MemoryRouter,
            { initialEntries: ["/dashboard/settings/dictation"] },
            createElement(VoiceActivationSettingsSection),
          ),
        ),
      );
    });
  };

  const setPrefs = (overrides: Record<string, unknown> = {}) => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    setAppState((state) => ({
      ...state,
      userPrefs: {
        ...basePrefs,
        ...overrides,
      } as unknown as typeof state.userPrefs,
    }));
  };

  const openDialog = () => {
    render();
    const row = document.getElementById("setting-voice_activation");
    expect(row).not.toBeNull();
    act(() => row?.click());
  };

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setPrefs();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens with a setup checklist instead of a bare switch", () => {
    openDialog();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Set up voice activation");
    expect(dialog?.textContent).toContain("Choose a start phrase");
    expect(dialog?.textContent).toContain("Choose a stop phrase");
    expect(dialog?.textContent).toContain("Turn on voice activation");
    expect(dialog?.textContent).toContain("2 of 3");
  });

  it("disables the behavior tab until the feature is on", () => {
    openDialog();
    const tabs = Array.from(
      document.querySelectorAll<HTMLElement>('[role="tab"]'),
    );
    const behavior = tabs.find((tab) => tab.textContent === "Behavior");
    expect((behavior as HTMLButtonElement | undefined)?.disabled).toBe(true);
  });

  it("expands the phrase editor in place instead of opening another dialog", () => {
    openDialog();
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
    const summary = Array.from(
      document.querySelectorAll<HTMLElement>("[aria-expanded]"),
    ).find((node) => node.textContent?.includes("Start phrase"));
    expect(summary).toBeTruthy();
    act(() => summary?.click());
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Start phrase"]',
      ),
    ).not.toBeNull();
    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
  });

  it("marks only the phrase that fails validation", () => {
    setPrefs({ voiceActivationStartPhrase: "" });
    openDialog();
    const start = document.querySelector<HTMLInputElement>(
      'input[aria-label="Start phrase"]',
    );
    const stop = document.querySelector<HTMLInputElement>(
      'input[aria-label="Stop phrase"]',
    );
    expect(start).not.toBeNull();
    expect(stop).not.toBeNull();
    // Open the disclosure before typing, the state the user reaches first.
    const summary = Array.from(
      document.querySelectorAll<HTMLElement>("[aria-expanded]"),
    ).find((node) => node.textContent?.includes("Start phrase"));
    act(() => summary?.click());
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(start, "a");
      start?.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    act(() => {
      start?.dispatchEvent(
        new window.FocusEvent("focusout", { bubbles: true }),
      );
    });
    expect(start?.getAttribute("aria-invalid")).toBe("true");
    expect(stop?.getAttribute("aria-invalid")).not.toBe("true");
  });

  it("keeps the turn-on switch disabled until valid phrase drafts are saved", () => {
    openDialog();
    const summary = Array.from(
      document.querySelectorAll<HTMLElement>("[aria-expanded]"),
    ).find((node) => node.textContent?.includes("Start phrase"));
    act(() => summary?.click());
    const start = document.querySelector<HTMLInputElement>(
      'input[aria-label="Start phrase"]',
    );
    expect(start).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(start, "Wake up");
      start?.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    const dialog = document.querySelector('[role="dialog"]');
    const toggle = dialog?.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(setVoiceActivationPhrases).not.toHaveBeenCalled();
    expect(toggle?.disabled).toBe(true);
    expect(dialog?.textContent).toContain(
      "Set and save both phrases before turning this on.",
    );
  });

  it("keeps the disable action available while an enabled phrase draft is invalid", async () => {
    setPrefs({ voiceActivationEnabled: true });
    openDialog();
    await act(async () => {
      await Promise.resolve();
    });
    const summary = Array.from(
      document.querySelectorAll<HTMLElement>("[aria-expanded]"),
    ).find((node) => node.textContent?.includes("Start phrase"));
    act(() => summary?.click());
    const start = document.querySelector<HTMLInputElement>(
      'input[aria-label="Start phrase"]',
    );
    expect(start).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(start, "a");
      start?.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    const toggle = document
      .querySelector('[role="dialog"]')
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(toggle?.disabled).toBe(false);
  });

  it("disables the turn-on switch while a phrase is unusable", () => {
    setPrefs({ voiceActivationStartPhrase: "a" });
    openDialog();
    const dialog = document.querySelector('[role="dialog"]');
    const toggle = dialog?.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.disabled).toBe(true);
    expect(dialog?.textContent).toContain(
      "Set and save both phrases before turning this on.",
    );
  });
});

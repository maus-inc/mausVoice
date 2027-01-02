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

vi.mock("../../actions/app.actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../actions/app.actions")>()),
  showErrorSnackbar: vi.fn(),
  showSnackbar: vi.fn(),
}));

// The store is imported after the mock factory is hoisted, so the factory
// reaches it through a holder the test fills in below.
const storeBridge = vi.hoisted(() => ({
  setAppState: null as null | ((updater: (state: never) => unknown) => void),
}));

vi.mock("../../actions/voice-activation.actions", () => ({
  clearVoiceActivationModelOutcome: vi.fn(),
  clearVoiceActivationSamples: vi.fn(() => Promise.resolve()),
  deleteVoiceActivationSample: vi.fn(() => Promise.resolve()),
  getVoiceActivationModelStatus: vi.fn(() =>
    Promise.resolve({
      downloaded: true,
      valid: true,
    }),
  ),
  getVoiceActivationStatus: vi.fn(() => Promise.resolve("Armed")),
  loadVoiceActivationSampleAudio: vi.fn(() => Promise.resolve("")),
  stageVoiceActivationSample: vi.fn(() =>
    Promise.resolve({
      recorded: { id: null, heard: "" },
      phrase: "",
    }),
  ),
  commitVoiceActivationSample: vi.fn(() => Promise.resolve(true)),
  discardVoiceActivationSample: vi.fn(() => Promise.resolve()),
  downloadVoiceActivationModel: vi.fn(() => Promise.resolve(true)),
  cancelVoiceActivationModelDownload: vi.fn(() => Promise.resolve()),
  replaceVoiceActivationSample: vi.fn(() => Promise.resolve()),
  resetVoiceActivationPhrases: vi.fn(() => Promise.resolve()),
  retagVoiceActivationSamples: vi.fn(() => Promise.resolve()),
  setVoiceActivationAudibleFeedback: vi.fn(() => Promise.resolve()),
  setVoiceActivationDisableFailure: vi.fn((failure: string | null) => {
    storeBridge.setAppState?.(
      (state: { voiceActivationRuntime: Record<string, unknown> }) => ({
        voiceActivationRuntime: {
          ...state.voiceActivationRuntime,
          disableFailure: failure,
        },
      }),
    );
  }),
  setVoiceActivationEnabled: vi.fn(() => Promise.resolve(true)),
  setVoiceActivationPhrases: vi.fn(() => Promise.resolve()),
  setVoiceActivationRetainSamples: vi.fn(() => Promise.resolve()),
  setVoiceActivationSensitivity: vi.fn(() => Promise.resolve()),
  setVoiceActivationVisualFeedback: vi.fn(() => Promise.resolve()),
  RESTART_FAILED_FLAG: "voiceActivationRestartFailed",
  VOICE_ACTIVATION_STOPPED_FLAG: "voiceActivationStoppedNotSaved",
  testVoiceActivationPhrase: vi.fn(() =>
    Promise.resolve({
      detected: true,
      heard: "hey maus",
    }),
  ),
  undoVoiceActivationSampleDeletes: vi.fn(() => Promise.resolve(true)),
}));

import { showSnackbar } from "../../actions/app.actions";
import {
  VOICE_ACTIVATION_STOPPED_FLAG,
  cancelVoiceActivationModelDownload,
  clearVoiceActivationSamples,
  commitVoiceActivationSample,
  deleteVoiceActivationSample,
  getVoiceActivationModelStatus,
  setVoiceActivationAudibleFeedback,
  setVoiceActivationEnabled,
  setVoiceActivationPhrases,
  setVoiceActivationRetainSamples,
  setVoiceActivationSensitivity,
  setVoiceActivationVisualFeedback,
  undoVoiceActivationSampleDeletes,
} from "../../actions/voice-activation.actions";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";

storeBridge.setAppState = setAppState as never;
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

  const setRuntime = (patch: Record<string, unknown>) => {
    setAppState((state) => ({
      ...state,
      voiceActivationRuntime: {
        ...state.voiceActivationRuntime,
        ...patch,
      },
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

  it("stacks the phrases, then the switch, then the recordings", () => {
    openDialog();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const text = dialog?.textContent ?? "";
    const start = text.indexOf("Start phrase");
    const stop = text.indexOf("Stop phrase");
    const enable = text.indexOf("Hands-free voice activation");
    const recordings = text.indexOf("Keep recordings on this device");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(stop).toBeGreaterThan(start);
    expect(enable).toBeGreaterThan(stop);
    expect(recordings).toBeGreaterThan(enable);
  });

  it("disables Cancel while the staged clip is being committed", async () => {
    let finishCommit!: (accepted: boolean) => void;
    vi.mocked(commitVoiceActivationSample).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishCommit = resolve;
        }),
    );
    openDialog();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const recordPhrase = Array.from(
      dialog?.querySelectorAll("button") ?? [],
    ).find((button) => button.textContent === "Record phrase");
    expect(recordPhrase).toBeTruthy();
    await act(() => {
      recordPhrase?.click();
    });

    const panel = document.querySelector<HTMLElement>('[role="region"]');
    const recordSample = Array.from(
      panel?.querySelectorAll("button") ?? [],
    ).find((button) => button.textContent === "Record sample");
    expect(recordSample).toBeTruthy();
    await act(async () => {
      recordSample?.click();
      await Promise.resolve();
    });

    const cancel = Array.from(panel?.querySelectorAll("button") ?? []).find(
      (button) => button.textContent === "Cancel",
    );
    expect(cancel?.disabled).toBe(true);

    await act(async () => {
      finishCommit(true);
      await Promise.resolve();
    });
    expect(panel?.textContent).toContain("Recorded 1 of 3 samples");
    expect(cancel?.disabled).toBe(false);
  });

  it("counts saved samples after a phrase retag clears detection", () => {
    setPrefs({
      voiceActivationSamples: JSON.stringify([
        {
          id: "a",
          kind: "start",
          phrase: "hey maus",
          durationMs: 1_000,
          createdAt: 1,
        },
        {
          id: "b",
          kind: "start",
          phrase: "hey maus",
          durationMs: 1_000,
          createdAt: 2,
        },
        {
          id: "c",
          kind: "start",
          phrase: "hey maus",
          durationMs: 1_000,
          createdAt: 3,
        },
      ]),
    });
    openDialog();

    const panel = document.querySelector<HTMLElement>('[role="region"]');
    expect(panel?.textContent).toContain("Recorded 3 of 3 samples");
    expect(panel?.textContent).not.toContain("Confirmed");
  });

  it("hides the behavior settings until the feature is on", () => {
    openDialog();
    expect(
      document.querySelector('[role="dialog"]')?.textContent,
    ).not.toContain("Sensitivity");
  });

  it("shows the behavior settings once the feature is on", () => {
    setPrefs({ voiceActivationEnabled: true });
    openDialog();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Sensitivity",
    );
  });

  it("names the sensitivity listbox and applies its selected value", async () => {
    setPrefs({ voiceActivationEnabled: true });
    openDialog();

    const row = document.querySelector<HTMLElement>(
      '[data-setting-key="voice_activation_sensitivity"]',
    );
    const trigger = row?.querySelector<HTMLElement>('[role="combobox"]');
    expect(trigger?.getAttribute("aria-label")).toBe(
      "Voice activation sensitivity",
    );
    act(() => {
      trigger?.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    const listbox = document.querySelector<HTMLElement>('[role="listbox"]');
    expect(listbox?.getAttribute("aria-label")).toBe(
      "Voice activation sensitivity",
    );
    const highOption = Array.from(
      listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? [],
    ).find((option) => option.textContent?.includes("High"));
    expect(highOption).toBeTruthy();
    expect(
      (
        highOption?.getAttribute("aria-label") ??
        highOption?.textContent ??
        ""
      ).trim(),
    ).not.toBe("");
    act(() => highOption?.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    expect(setVoiceActivationSensitivity).toHaveBeenCalledWith("high");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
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

  it("disables the turn-on switch while a phrase is unusable", () => {
    setPrefs({ voiceActivationStartPhrase: "a" });
    openDialog();
    const dialog = document.querySelector('[role="dialog"]');
    const toggle = dialog?.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.disabled).toBe(true);
    // The reason sits in the phrases card directly above the switch, so the
    // disabled control never needs a tooltip to explain itself.
    expect(dialog?.textContent).toContain("Use at least two characters.");
  });

  it("keeps the turn-on switch enabled for a valid saved pair", () => {
    openDialog();
    const toggle = document
      .querySelector('[role="dialog"]')
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(toggle?.disabled).toBe(false);
  });

  it("keeps the turn-on switch disabled after a failed phrase save", async () => {
    // Regression: the switch used to depend only on draft validity, so a
    // failed save let the worker start with the previous saved phrases while
    // the dialog showed the new ones.
    vi.mocked(setVoiceActivationPhrases).mockRejectedValueOnce(
      new Error("preference write failed"),
    );
    openDialog();
    const summary = Array.from(
      document.querySelectorAll<HTMLElement>("[aria-expanded]"),
    ).find((node) => node.textContent?.includes("Start phrase"));
    act(() => summary?.click());
    const field = document.querySelector<HTMLInputElement>(
      'input[aria-label="Start phrase"]',
    );
    expect(field).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(field, "Hey Robot");
      field?.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    act(() => {
      field?.dispatchEvent(
        new window.FocusEvent("focusout", { bubbles: true }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    const toggle = document
      .querySelector('[role="dialog"]')
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(toggle?.disabled).toBe(true);
  });

  it("shows the could-not-start alert when enabling rejects", async () => {
    // Regression: a thrown enable failure bypassed the `.then`, so the switch
    // reported no outcome and the rejection went unhandled. The catch now
    // surfaces the same alert a `false` result does.
    vi.mocked(setVoiceActivationEnabled).mockRejectedValueOnce(
      new Error("preference write failed"),
    );
    openDialog();
    const toggle = document
      .querySelector('[role="dialog"]')
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Voice activation could not be enabled",
    );
  });

  it("handles a rejected recordings toggle instead of leaking it", async () => {
    // Regression: the tab setters were fire-and-forget with no catch, so a
    // failed preference write rejected unhandled. The shared toggle wrapper
    // must consume the rejection.
    vi.mocked(setVoiceActivationRetainSamples).mockRejectedValueOnce(
      new Error("preference write failed"),
    );
    openDialog();
    const retain = document.querySelector<HTMLInputElement>(
      '#setting-voice_activation_retain_samples input[type="checkbox"]',
    );
    expect(retain).not.toBeNull();
    await act(async () => {
      retain?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(setVoiceActivationRetainSamples).toHaveBeenCalledTimes(1);
  });

  it("shows the could-not-disable alert when turning off fails", async () => {
    // A failed stop must be reported: the worker may still be listening even
    // though the switch shows off.
    setPrefs({ voiceActivationEnabled: true });
    vi.mocked(setVoiceActivationEnabled).mockRejectedValueOnce(
      new Error("the microphone is busy"),
    );
    openDialog();
    const toggle = document.querySelector<HTMLInputElement>(
      '#setting-voice_activation_enabled input[type="checkbox"]',
    );
    expect(toggle?.checked).toBe(true);
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Voice activation could not be turned off",
    );
  });

  it("keeps the stop warning when the user leaves Settings and returns", async () => {
    // The saved preference is off while the microphone may still be listening,
    // so the warning cannot live in the panel's own state and vanish with it.
    setPrefs({ voiceActivationEnabled: true });
    vi.mocked(setVoiceActivationEnabled).mockRejectedValueOnce(
      new Error("the microphone is busy"),
    );
    openDialog();
    const toggle = document.querySelector<HTMLInputElement>(
      '#setting-voice_activation_enabled input[type="checkbox"]',
    );
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Voice activation could not be turned off",
    );

    // Leave the screen entirely and come back with a fresh root.
    act(() => root.unmount());
    root = createRoot(container);
    openDialog();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Voice activation could not be turned off",
    );
  });

  it("offers a retry that asks to stop again after a second stop fails", async () => {
    // The off preference is already saved when the second stop fails, so the
    // switch reads off and its next click asks to enable. The alert must offer
    // a way to ask for a stop, not leave the person clicking "on".
    setPrefs({ voiceActivationEnabled: true });
    vi.mocked(setVoiceActivationEnabled).mockRejectedValueOnce(
      new Error("the microphone is busy"),
    );
    openDialog();
    const toggle = document.querySelector<HTMLInputElement>(
      '#setting-voice_activation_enabled input[type="checkbox"]',
    );
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    const retry = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Retry stopping",
    );
    expect(retry).toBeDefined();
    vi.mocked(setVoiceActivationEnabled).mockClear();
    await act(async () => {
      retry?.click();
      await Promise.resolve();
    });
    expect(setVoiceActivationEnabled).toHaveBeenCalledWith(false);
  });

  it("reports a stopped microphone when only the setting failed to save", async () => {
    // The stop succeeded and the write failed, so the microphone is off. The
    // alert must not claim it may still be listening.
    setPrefs({ voiceActivationEnabled: true });
    vi.mocked(setVoiceActivationEnabled).mockRejectedValueOnce(
      Object.assign(new Error("disk full"), {
        [VOICE_ACTIVATION_STOPPED_FLAG]: true,
      }),
    );
    openDialog();
    const toggle = document.querySelector<HTMLInputElement>(
      '#setting-voice_activation_enabled input[type="checkbox"]',
    );
    expect(toggle?.checked).toBe(true);
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
    });
    const text = document.querySelector('[role="dialog"]')?.textContent;
    expect(text).toContain(
      "Voice activation stopped listening, but the change was not saved",
    );
    expect(text).not.toContain("could not be turned off");
  });

  // The behavior setters are the same fire-and-forget pattern as the
  // recordings toggle, reached through a different control, so each must
  // attach a catch too.
  const expectBehaviorToggleToCatch = async (
    setter: { mockReturnValueOnce: (value: Promise<void>) => unknown },
    settingKey: string,
  ) => {
    const rejecting = Promise.reject(new Error("preference write failed"));
    // Handle it for the runner first, then observe the catch the production
    // setter attaches to the same promise.
    rejecting.catch(() => undefined);
    const catchSpy = vi.spyOn(rejecting, "catch");
    setter.mockReturnValueOnce(rejecting);
    setPrefs({ voiceActivationEnabled: true });
    openDialog();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const toggle = document.querySelector<HTMLInputElement>(
      `#setting-${settingKey} input[type="checkbox"]`,
    );
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(catchSpy).toHaveBeenCalled();
  };

  it("handles a rejected visual-feedback toggle instead of leaking it", async () => {
    await expectBehaviorToggleToCatch(
      vi.mocked(setVoiceActivationVisualFeedback),
      "voice_activation_visual_feedback",
    );
  });

  it("handles a rejected audible-feedback toggle instead of leaking it", async () => {
    await expectBehaviorToggleToCatch(
      vi.mocked(setVoiceActivationAudibleFeedback),
      "voice_activation_audible_feedback",
    );
  });

  // The recordings section is stacked in the dialog rather than behind a tab.
  const openRecordingsTab = () => openDialog();

  const lastSnackbar = () =>
    vi.mocked(showSnackbar).mock.calls.at(-1) as
      [string, { action?: { label: string; onClick: () => void } }] | undefined;

  it("offers undo after removing a saved recording", async () => {
    vi.mocked(deleteVoiceActivationSample).mockResolvedValueOnce(true);
    setPrefs({
      voiceActivationEnabled: true,
      voiceActivationSamples: JSON.stringify([
        {
          id: "clip-1",
          kind: "start",
          durationMs: 1200,
          createdAt: 0,
          detected: true,
        },
      ]),
    });
    openRecordingsTab();
    const remove = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete start recording"]',
    );
    expect(remove).not.toBeNull();
    await act(() => {
      remove?.click();
    });
    const snackbar = lastSnackbar();
    expect(snackbar?.[0]).toBe(
      "Recording removed. Undo available for 5 seconds.",
    );
    expect(snackbar?.[1].action?.label).toBe("Undo");
    await act(async () => {
      snackbar?.[1].action?.onClick();
      await Promise.resolve();
    });
    expect(undoVoiceActivationSampleDeletes).toHaveBeenCalledWith(["clip-1"]);
  });

  it("offers one undo for a bulk removal", async () => {
    vi.mocked(clearVoiceActivationSamples).mockResolvedValueOnce([
      "clip-1",
      "clip-2",
    ]);
    setPrefs({
      voiceActivationEnabled: true,
      voiceActivationSamples: JSON.stringify([
        {
          id: "clip-1",
          kind: "start",
          durationMs: 1200,
          createdAt: 0,
          detected: true,
        },
        {
          id: "clip-2",
          kind: "stop",
          durationMs: 900,
          createdAt: 0,
          detected: true,
        },
      ]),
    });
    openRecordingsTab();
    const deleteAll = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((node) => node.textContent?.includes("Delete all"));
    expect(deleteAll).toBeDefined();
    await act(() => {
      deleteAll?.click();
    });
    const confirm = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((node) => node.textContent === "Delete recordings");
    expect(confirm).toBeDefined();
    await act(async () => {
      confirm?.click();
      await Promise.resolve();
    });
    const snackbar = lastSnackbar();
    expect(snackbar?.[0]).toBe(
      "Recordings removed. Undo available for 5 seconds.",
    );
    await act(async () => {
      snackbar?.[1].action?.onClick();
      await Promise.resolve();
    });
    expect(undoVoiceActivationSampleDeletes).toHaveBeenCalledWith([
      "clip-1",
      "clip-2",
    ]);
  });

  it("aligns card captions at the content edge with no empty icon lane", () => {
    setPrefs({ voiceActivationEnabled: true });
    openDialog();
    const dialog = document.querySelector('[role="dialog"]');
    const note = Array.from(dialog?.querySelectorAll("*") ?? []).find(
      (element) =>
        element.children.length === 0 &&
        element.textContent?.includes(
          "The microphone stays active while this is on",
        ),
    );
    expect(note).toBeTruthy();
    expect(note?.parentElement?.querySelector("[aria-hidden]")).toBeNull();
  });

  describe("model download lifecycle", () => {
    const snapshot = (patch: Record<string, unknown> = {}) => ({
      jobId: "job-1",
      model: "sense-voice",
      status: "running",
      bytesDownloaded: 100,
      totalBytes: 200,
      progress: 0.42,
      error: null,
      ...patch,
    });

    it("shows determinate progress and cancels the transfer", async () => {
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      const block = document.querySelector(
        '[data-voice-activation-model-phase="downloading"]',
      );
      expect(block).not.toBeNull();
      expect(block?.textContent).toContain("42%");
      const cancel = Array.from(block?.querySelectorAll("button") ?? []).find(
        (button) => button.textContent === "Cancel",
      );
      expect(cancel).toBeTruthy();
      await act(async () => {
        cancel?.click();
        await Promise.resolve();
      });
      expect(cancelVoiceActivationModelDownload).toHaveBeenCalled();
    });

    it("announces the move from downloading to verifying", () => {
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      const region = () =>
        document.querySelector(
          '[data-voice-activation-transfer-status] [role="status"]',
        );
      expect(region()?.textContent).toBe("Downloading the speech model...");
      act(() =>
        setRuntime({ modelPhase: "verifying", modelDownload: snapshot() }),
      );
      expect(region()?.textContent).toBe("Verifying the speech model...");
      // The percentage stays outside the region, so each step is silent.
      expect(region()?.textContent).not.toContain("%");
    });

    it("keeps one status node through a rejected cancel", () => {
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      const region = () =>
        document.querySelector(
          '[data-voice-activation-transfer-status] [role="status"]',
        );
      const first = region();
      expect(first).not.toBeNull();

      act(() => setRuntime({ modelPhase: "cancel-failed" }));
      expect(region()).toBe(first);
      expect(region()?.textContent).toBe("Downloading the speech model...");

      // The retained snapshot says the bytes arrived, so the same node now
      // carries the verifying text instead of a remounted node with new text.
      act(() =>
        setRuntime({
          modelPhase: "cancel-failed",
          modelDownload: snapshot({ status: "completed", progress: 1 }),
        }),
      );
      expect(region()).toBe(first);
      expect(region()?.textContent).toBe("Verifying the speech model...");
    });

    it("reports a failed enable that lands after the model is ready", async () => {
      // The card renders nothing for `ready`, so a detector or worker failure
      // after a successful download has no message of its own. Suppressing the
      // generic warning there left the switch off with no explanation.
      vi.mocked(setVoiceActivationEnabled).mockResolvedValueOnce(false);
      setRuntime({ modelPhase: "ready", modelDownload: null });
      openDialog();
      const toggle = document
        .querySelector('[role="dialog"]')
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      await act(async () => {
        toggle?.click();
        await Promise.resolve();
      });
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        "Voice activation could not be enabled",
      );
    });

    it("shows an indeterminate bar when no real progress is reported", () => {
      setRuntime({
        modelPhase: "downloading",
        modelDownload: snapshot({ progress: null }),
      });
      openDialog();
      const block = document.querySelector(
        '[data-voice-activation-model-phase="downloading"]',
      );
      expect(block?.textContent).toContain("Downloading the speech model");
      expect(block?.textContent).not.toContain("%");
    });

    it("reports verifying after the bytes arrive", () => {
      setRuntime({
        modelPhase: "verifying",
        modelDownload: snapshot({ status: "completed", progress: 1 }),
      });
      openDialog();
      const block = document.querySelector(
        '[data-voice-activation-model-phase="verifying"]',
      );
      expect(block?.textContent).toContain("Verifying the speech model");
    });

    it("focuses the retry with the reason after a failed download", () => {
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      // The Cancel button unmounts when the transfer fails, so focus falls to
      // the body and the alert recovers it.
      (document.activeElement as HTMLElement | null)?.blur();
      act(() =>
        setRuntime({ modelPhase: "failed", modelError: "network down" }),
      );
      const block = document.querySelector(
        '[data-voice-activation-model-phase="failed"]',
      );
      expect(block?.textContent).toContain("network down");
      expect(block?.textContent).toContain("Retry");
      const action = Array.from(block?.querySelectorAll("button") ?? []).find(
        (button) => button.textContent === "Retry",
      );
      expect(document.activeElement).toBe(action);
    });

    it("focuses the download action after a cancelled transfer", () => {
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      (document.activeElement as HTMLElement | null)?.blur();
      act(() => setRuntime({ modelPhase: "cancelled" }));
      const block = document.querySelector(
        '[data-voice-activation-model-phase="cancelled"]',
      );
      expect(block?.textContent).toContain("cancelled");
      expect(block?.textContent).toContain("Download");
      const action = Array.from(block?.querySelectorAll("button") ?? []).find(
        (button) => button.textContent === "Download",
      );
      expect(document.activeElement).toBe(action);
    });

    it("keeps progress and Cancel when the cancel is rejected", () => {
      setRuntime({
        modelPhase: "cancel-failed",
        modelDownload: snapshot(),
        modelError: "The speech model download could not be cancelled.",
      });
      openDialog();
      const alert = document.querySelector(
        '[data-voice-activation-model-phase="cancel-failed"]',
      );
      expect(alert?.textContent).toContain("could not be cancelled");
      expect(alert?.textContent).not.toContain("could not be downloaded");
      // The transfer is still running, so its progress and Cancel stay.
      const progress = document.querySelector(
        '[data-voice-activation-model-phase="downloading"]',
      );
      expect(progress?.textContent).toContain("42%");
      const cancel = Array.from(
        progress?.querySelectorAll("button") ?? [],
      ).find((button) => button.textContent === "Cancel");
      expect(cancel).toBeTruthy();
    });

    it("keeps verifying after a rejected cancel during validation", () => {
      setRuntime({
        modelPhase: "cancel-failed",
        modelDownload: snapshot({ status: "completed", progress: 1 }),
      });
      openDialog();
      const alert = document.querySelector(
        '[data-voice-activation-model-phase="cancel-failed"]',
      );
      expect(alert?.textContent).toContain("could not be cancelled");
      // The bytes already arrived, so the retained snapshot reads as
      // verification rather than a download at 100%.
      const progress = document.querySelector(
        '[data-voice-activation-model-phase="verifying"]',
      );
      expect(progress?.textContent).toContain("Verifying the speech model");
      expect(
        document.querySelector(
          '[data-voice-activation-model-phase="downloading"]',
        ),
      ).toBeNull();
    });

    it("moves focus to the switch when the download finishes", () => {
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      (document.activeElement as HTMLElement | null)?.blur();
      act(() => setRuntime({ modelPhase: "ready", modelDownload: null }));
      // The whole card unmounts on ready, so focus lands on the enable switch
      // instead of the body.
      const toggle = document.querySelector(
        '[data-setting-key="voice_activation_enabled"] input',
      );
      expect(toggle).toBeTruthy();
      expect(document.activeElement).toBe(toggle);
    });

    it("waits for a disabled switch before paying the focus it owes", async () => {
      // `ready` arrives before the detector and worker start, so the switch is
      // still disabled when the card unmounts and a focus attempt there does
      // nothing. The recovery must land once the enable finishes.
      let finishEnable!: (value: boolean) => void;
      vi.mocked(setVoiceActivationEnabled).mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishEnable = resolve;
          }),
      );
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      const toggle = document.querySelector<HTMLInputElement>(
        '[data-setting-key="voice_activation_enabled"] input',
      );
      await act(async () => {
        toggle?.click();
        await Promise.resolve();
      });
      expect(toggle?.disabled).toBe(true);

      (document.activeElement as HTMLElement | null)?.blur();
      act(() => setRuntime({ modelPhase: "ready", modelDownload: null }));
      expect(toggle?.disabled).toBe(true);
      expect(document.activeElement).not.toBe(toggle);

      await act(async () => {
        finishEnable(true);
        await Promise.resolve();
      });
      expect(toggle?.disabled).toBe(false);
      expect(document.activeElement).toBe(toggle);
    });

    it("recovers focus when a rejected cancel later fails", () => {
      setRuntime({ modelPhase: "cancel-failed", modelDownload: snapshot() });
      openDialog();
      (document.activeElement as HTMLElement | null)?.blur();
      act(() =>
        setRuntime({ modelPhase: "failed", modelError: "network down" }),
      );
      const block = document.querySelector(
        '[data-voice-activation-model-phase="failed"]',
      );
      const action = Array.from(block?.querySelectorAll("button") ?? []).find(
        (button) => button.textContent === "Retry",
      );
      expect(document.activeElement).toBe(action);
    });

    it("keeps the download prompt hidden while a transfer is running", async () => {
      vi.mocked(getVoiceActivationModelStatus).mockResolvedValue({
        downloaded: false,
        valid: false,
      });
      setPrefs({ voiceActivationEnabled: true });
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.body.textContent).not.toContain("is not downloaded");
    });

    it("offers the download once no transfer is running", async () => {
      vi.mocked(getVoiceActivationModelStatus).mockResolvedValue({
        downloaded: false,
        valid: false,
      });
      setPrefs({ voiceActivationEnabled: true });
      setRuntime({ modelPhase: "idle" });
      openDialog();
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.body.textContent).toContain("is not downloaded");
    });

    it("does not steal focus when a failed phase is already present on open", () => {
      setRuntime({ modelPhase: "failed", modelError: "network down" });
      openDialog();
      const block = document.querySelector(
        '[data-voice-activation-model-phase="failed"]',
      );
      const action = Array.from(block?.querySelectorAll("button") ?? []).find(
        (button) => button.textContent === "Retry",
      );
      expect(action).toBeTruthy();
      expect(document.activeElement).not.toBe(action);
    });

    it("keeps the transfer state when the dialog is reopened", () => {
      setRuntime({ modelPhase: "downloading", modelDownload: snapshot() });
      openDialog();
      expect(
        document.querySelector(
          '[data-voice-activation-model-phase="downloading"]',
        ),
      ).not.toBeNull();

      act(() => root.unmount());
      container.remove();
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      openDialog();

      expect(
        document.querySelector(
          '[data-voice-activation-model-phase="downloading"]',
        ),
      ).not.toBeNull();
    });
  });
});

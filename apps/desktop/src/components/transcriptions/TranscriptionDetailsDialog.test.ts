// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Transcription } from "@maus-inc/types";
import { POST_PROCESS_ERROR_CATEGORY } from "../../actions/post-process-error-category";
import { POST_PROCESS_TRUNCATED_WARNING } from "../../utils/prompt.utils";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { setMatchMedia } from "../../../test/helpers/jsdom-ui-harness";

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: vi.fn(() => Promise.resolve(null)) };
});

vi.mock("../../repos", () => ({
  getTranscriptionRepo: () => ({}),
}));

const saveMocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../../actions/auto-learn.actions", () => ({
  saveCorrectedTranscript: saveMocks.save,
}));

vi.mock("react-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-intl")>();
  return {
    ...actual,
    useIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage,
    }),
    FormattedMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
  };
});

import { TranscriptionDetailsDialog } from "./TranscriptionDetailsDialog";
import { UnconfirmedTranscriptSaveError } from "../../utils/transcript-save-error";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const baseTranscription: Transcription = {
  id: "t-1",
  createdAt: "2026-08-01T12:00:00.000Z",
  createdByUserId: "user-1",
  transcript: "hello world",
  isDeleted: false,
};

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

const seed = (overrides: Partial<Transcription>) => {
  produceAppState((draft) => {
    draft.transcriptionById["t-1"] = { ...baseTranscription, ...overrides };
    draft.transcriptions.transcriptionIds = ["t-1"];
    draft.transcriptions.detailsDialogTranscriptionId = "t-1";
    draft.transcriptions.detailsDialogOpen = true;
  });
};

const stubMatchMedia = () => setMatchMedia(false);

const render = async (container: HTMLElement) => {
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(TranscriptionDetailsDialog));
  });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (dialog) {
    const titleId = dialog.getAttribute("aria-labelledby");
    expect(titleId).toBeTruthy();
    expect(document.getElementById(titleId!)?.textContent).toBe(
      "Transcription Details",
    );
  }
  return root;
};

// The dialog renders into a portal, so assert against the whole document.
const bodyText = () => document.body.textContent ?? "";

describe("TranscriptionDetailsDialog post-processing model field", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
    resetState();
    container = document.createElement("div");
    document.body.appendChild(container);
    stubMatchMedia();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    container.remove();
    resetState();
  });

  it("names the editable transcript with its visible label", async () => {
    seed({});
    root = await render(container);
    const edit = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Edit",
    );
    expect(edit).toBeDefined();
    act(() => edit!.click());
    const field = document.querySelector<HTMLTextAreaElement>(
      'textarea:not([aria-hidden="true"])',
    )!;
    const label = document.getElementById(
      field.getAttribute("aria-labelledby")!,
    );
    expect(label?.textContent).toBe("Final transcription");
    expect(field.value).toBe("hello world");
    expect(document.activeElement).toBe(field);
    const cancel = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Cancel",
    )!;
    act(() => {
      cancel.focus();
      cancel.click();
    });
    expect(document.activeElement?.textContent?.trim()).toBe("Edit");
    act(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(getAppState().transcriptions.detailsDialogOpen).toBe(false);
  });

  it("keeps a keyboard target when the focused Save becomes disabled", async () => {
    saveMocks.save.mockReset().mockImplementation(() => new Promise(() => {}));
    seed({});
    root = await render(container);
    const button = (name: string) =>
      Array.from(document.querySelectorAll("button")).find(
        (element) => element.textContent?.trim() === name,
      )!;
    act(() => button("Edit").click());
    const field = document.querySelector<HTMLTextAreaElement>(
      'textarea:not([aria-hidden="true"])',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(field, "corrected text");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = button("Save");
    act(() => {
      save.focus();
      save.click();
    });
    expect(saveMocks.save).toHaveBeenCalledTimes(1);
    expect(save.disabled).toBe(true);
    expect(document.activeElement).toBe(button("Close"));
    act(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(getAppState().transcriptions.detailsDialogOpen).toBe(false);
  });

  it("makes the feedback container the keyboard-scrollable region", async () => {
    saveMocks.save.mockReset().mockResolvedValue({
      learnedTerms: [],
      failedTerms: 1,
      dictionarySuppressed: false,
    });
    seed({});
    root = await render(container);
    const button = (name: string) =>
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === name,
      )!;
    act(() => button("Edit").click());
    const field = document.querySelector<HTMLTextAreaElement>(
      'textarea:not([aria-hidden="true"])',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(field, "corrected text");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save").click());
    const alert = document.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.tabIndex).toBe(0);
    const rules = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .map((rule) => rule.cssText)
      .join("\n");
    const classes = [...alert.classList].filter((name) =>
      name.startsWith("css-"),
    );
    expect(
      classes.some((name) =>
        rules
          .split("\n")
          .some(
            (rule) =>
              rule.startsWith(`.${name} .MuiAlert-message`) &&
              /overflow:\s*visible/.test(rule),
          ),
      ),
    ).toBe(true);
  });

  it("retains a selectable draft and prevents retry after an unconfirmed transcript write", async () => {
    saveMocks.save
      .mockReset()
      .mockRejectedValue(
        new UnconfirmedTranscriptSaveError(new Error("response lost")),
      );
    seed({});
    root = await render(container);
    const button = (name: string) =>
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === name,
      )!;
    act(() => button("Edit").click());
    const field = document.querySelector<HTMLTextAreaElement>(
      'textarea:not([aria-hidden="true"])',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(field, "my correction");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save").click());
    expect(field.value).toBe("my correction");
    expect(field.readOnly).toBe(true);
    expect(field.disabled).toBe(false);
    expect(button("Save").disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    act(() => button("Cancel").click());
    expect(field.value).toBe("my correction");
    expect(field.isConnected).toBe(true);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Your transcript may still be saved.",
    );
    expect(document.querySelector('[role="alert"] button')).toBeNull();
    act(() => button("Save").click());
    expect(saveMocks.save).toHaveBeenCalledTimes(1);
  });

  it("does not move focus when a save starts from another control", async () => {
    saveMocks.save.mockReset().mockImplementation(() => new Promise(() => {}));
    seed({});
    root = await render(container);
    const button = (name: string) =>
      Array.from(document.querySelectorAll("button")).find(
        (element) => element.textContent?.trim() === name,
      )!;
    act(() => button("Edit").click());
    const field = document.querySelector<HTMLTextAreaElement>(
      'textarea:not([aria-hidden="true"])',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(field, "corrected text");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const retranscribe = button("Retranscribe");
    await act(async () => {
      retranscribe.focus();
      button("Save").click();
    });
    expect(saveMocks.save).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(retranscribe);
  });

  it("renders the persisted post-processing model", async () => {
    seed({
      postProcessMode: "api",
      postProcessDevice: "API • Groq",
      postProcessModel: "openai/gpt-oss-20b",
    });
    root = await render(container);

    expect(bodyText()).toContain("openai/gpt-oss-20b");
  });

  it("falls back to Unknown when no model is persisted", async () => {
    seed({
      postProcessMode: "api",
      postProcessDevice: "API • Groq",
      postProcessModel: null,
    });
    root = await render(container);

    expect(bodyText()).toContain("Model");
    expect(bodyText()).toContain("Unknown");
  });

  it("still renders every metadata field after the DetailField refactor", async () => {
    seed({
      modelSize: "small",
      inferenceDevice: "Metal",
      transcriptionMode: "local",
      postProcessMode: "api",
      postProcessDevice: "API \u2022 Groq",
      postProcessModel: "openai/gpt-oss-20b",
      transcriptionDurationMs: 1500,
      postprocessDurationMs: 250,
    });
    root = await render(container);

    const text = bodyText();
    for (const label of [
      "Transcription Duration",
      "Post-processing Duration",
      "Device",
      "Model Size",
      "Processor",
      "Model",
      "API key",
    ]) {
      expect(text).toContain(label);
    }
    expect(text).toContain("Small");
    expect(text).toContain("Metal");
    expect(text).toContain("1.50s");
    expect(text).toContain("250ms");
    expect(text).toContain("openai/gpt-oss-20b");
  });

  it("renders failed provider categories as localized warning feedback", async () => {
    seed({
      warnings: [POST_PROCESS_ERROR_CATEGORY.providerLimit],
      postProcessFailed: true,
      postProcessFallback: false,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
    });
    root = await render(container);

    expect(bodyText()).toContain(
      "Styling failed because the provider request or usage limit was reached.",
    );
    expect(bodyText()).not.toContain(POST_PROCESS_ERROR_CATEGORY.providerLimit);
  });

  it("does not describe a successful local fallback as a total failure", async () => {
    seed({
      warnings: [POST_PROCESS_ERROR_CATEGORY.providerLimit],
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
    });
    root = await render(container);

    expect(bodyText()).toContain(
      "Online styling failed because the provider request or usage limit was reached. Your local style was applied instead.",
    );
    expect(bodyText()).not.toContain("Styling failed because");
  });

  it("describes a raw unusable-response marker instead of showing it verbatim", async () => {
    seed({
      warnings: [POST_PROCESS_TRUNCATED_WARNING],
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: null,
    });
    root = await render(container);

    expect(bodyText()).toContain(
      "The incomplete styling reply was discarded at the model's output limit. The previous text was kept.",
    );
    expect(bodyText()).not.toContain(POST_PROCESS_TRUNCATED_WARNING);
  });

  it("says the raw transcript was saved when the row kept no previous text", async () => {
    seed({
      warnings: [POST_PROCESS_TRUNCATED_WARNING],
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: null,
      // Displayed text equal to the sanitized column means this run saved the
      // raw ASR instead of keeping an older transcript.
      sanitizedTranscript: "hello world",
    });
    root = await render(container);

    expect(bodyText()).toContain(
      "The truncated styling reply was discarded at the model's output limit. The raw transcript was saved instead.",
    );
    expect(bodyText()).not.toContain("The previous text was kept.");
  });

  it("says the previous text was kept when the row differs from its sanitized column", async () => {
    seed({
      warnings: [POST_PROCESS_TRUNCATED_WARNING],
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: null,
      sanitizedTranscript: "an older kept transcript",
    });
    root = await render(container);

    expect(bodyText()).toContain(
      "The incomplete styling reply was discarded at the model's output limit. The previous text was kept.",
    );
    expect(bodyText()).not.toContain("raw transcript was saved instead");
  });

  it("keeps unrelated warnings verbatim on a fallback row", async () => {
    const dictionaryWarning =
      "Some dictionary entries were omitted from the post-processing glossary because the safe prompt budget was reached.";
    seed({
      warnings: [dictionaryWarning],
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: null,
    });
    root = await render(container);

    expect(bodyText()).toContain(dictionaryWarning);
    expect(bodyText()).not.toContain("styling reply was discarded");
  });

  it("refreshes warning feedback when outcome metadata changes but warnings do not", async () => {
    const warnings = [POST_PROCESS_ERROR_CATEGORY.providerLimit];
    seed({
      warnings,
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
    });
    root = await render(container);

    expect(bodyText()).toContain("Your local style was applied instead.");
    const storedWarnings = getAppState().transcriptionById["t-1"]?.warnings;

    act(() => {
      produceAppState((draft) => {
        const transcription = draft.transcriptionById["t-1"];
        if (!transcription)
          throw new Error("Transcription missing from test state");
        transcription.postProcessFailed = true;
        transcription.postProcessFallback = false;
      });
    });

    expect(getAppState().transcriptionById["t-1"]?.warnings).toBe(
      storedWarnings,
    );
    expect(bodyText()).toContain(
      "Styling failed because the provider request or usage limit was reached.",
    );
    expect(bodyText()).not.toContain("Your local style was applied instead.");
  });
});

// @vitest-environment jsdom
import type { ApiKey, Tone } from "@maus-inc/types";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { produceAppState, setAppState } from "../../store";

vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({
    replaceStyleHotkeys: vi.fn().mockResolvedValue([]),
  }),
}));

vi.mock("react-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-intl")>();
  return {
    ...actual,
    FormattedMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
    useIntl: () => ({
      formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
        defaultMessage,
    }),
  };
});

import { StyleHotkeysDialog } from "./StyleHotkeysDialog";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const tone: Tone = {
  id: "tone-1",
  name: "Meeting notes",
  promptTemplate: "Use concise meeting notes.",
  isSystem: false,
  createdAt: 1,
  sortOrder: 0,
};

const postProcessingKey: ApiKey = {
  id: "post-processing-key",
  name: "Post-processing",
  provider: "groq",
  createdAt: "2026-08-19T00:00:00.000Z",
  keyFull: "secret",
};

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

const setPostProcessingEnabled = (enabled: boolean) => {
  produceAppState((draft) => {
    draft.settings.aiPostProcessing.mode = enabled ? "api" : "none";
    draft.settings.aiPostProcessing.selectedApiKeyId = enabled
      ? postProcessingKey.id
      : null;
    if (enabled) {
      draft.apiKeyById[postProcessingKey.id] = postProcessingKey;
    }
  });
};

const findButton = (label: string): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label,
  );

const findEditableHotkey = (): HTMLDivElement | undefined =>
  [...document.body.querySelectorAll<HTMLDivElement>('div[tabindex="0"]')].find(
    (element) => element.textContent?.trim() === "Set hotkey",
  );

describe("StyleHotkeysDialog post-processing gate", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
    resetState();
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = true;
      draft.toneById[tone.id] = tone;
    });
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    resetState();
  });

  const renderDialog = async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(StyleHotkeysDialog));
    });
  };

  it("keeps hotkey rows functional even when LLM post-processing is off (fast path)", async () => {
    setPostProcessingEnabled(false);
    await renderDialog();

    // Fast local styling keeps hotkeys usable
    expect(findEditableHotkey()).toBeDefined();
    expect(findButton("Save")?.disabled).toBe(false);
  });

  it("keeps hotkey editing available when post-processing is configured", async () => {
    setPostProcessingEnabled(true);
    await renderDialog();

    expect(findEditableHotkey()).toBeDefined();
    expect(findButton("Save")?.disabled).toBe(false);
  });

  it("keeps rows enabled when post-processing is turned off (fast path)", async () => {
    setPostProcessingEnabled(true);
    await renderDialog();
    expect(findEditableHotkey()).toBeDefined();

    act(() => setPostProcessingEnabled(false));

    expect(findEditableHotkey()).toBeDefined();
    expect(findButton("Save")?.disabled).toBe(false);
  });

  it("renders a skeleton while style hotkeys are loading and an error alert when loading fails", async () => {
    setPostProcessingEnabled(true);
    produceAppState((draft) => {
      draft.toneById = {};
      draft.tones.status = "loading";
    });
    await renderDialog();

    expect(
      document.body.querySelector(
        '[data-testid="style-hotkeys-dialog-skeleton"]',
      ),
    ).not.toBeNull();
    expect(findButton("Save")?.disabled).toBe(true);

    act(() => {
      produceAppState((draft) => {
        draft.tones.status = "error";
      });
    });

    expect(
      document.body.querySelector('[data-testid="style-hotkeys-dialog-error"]'),
    ).not.toBeNull();
    expect(findButton("Save")?.disabled).toBe(true);
  });
});

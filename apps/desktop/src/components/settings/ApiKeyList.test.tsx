// @vitest-environment jsdom
import { createElement, type ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";
import { dialogAccessibleTitle } from "../../../test/helpers/dialog-accessibility";

// The redaction rules key on the `sk-` prefix, so the fixture keeps that shape. It is
// assembled from two parts so a secret scanner does not report a live key.
const FIXTURE_OPENROUTER_KEY = "sk-" + "or-fixture-key";

const mocks = vi.hoisted(() => ({
  createApiKey: vi.fn(() => Promise.resolve({ id: "new-key" })),
  deleteApiKey: vi.fn(() => Promise.resolve()),
  loadApiKeys: vi.fn(() => Promise.resolve()),
  updateApiKey: vi.fn(() => Promise.resolve()),
  showSnackbar: vi.fn(),
  showErrorSnackbar: vi.fn(),
  getTranscriptionModels: vi.fn(() => Promise.resolve([] as string[])),
  getGenerativeTextModels: vi.fn(() => Promise.resolve([] as string[])),
  testOpenAIRealtimeConnection: vi.fn(() => Promise.resolve(true)),
  onChange: vi.fn(),
  translatedModelPlaceholder: false,
  renderRealOpenRouterPicker: false,
  loadOpenRouterModels: vi.fn(),
  setOpenRouterSearchQuery: vi.fn(),
  toggleOpenRouterFavoriteModel: vi.fn(),
  holdTest: false,
  releaseTest: null as null | (() => void),
}));

vi.mock("../../actions/api-key.actions", () => ({
  createApiKey: mocks.createApiKey,
  deleteApiKey: mocks.deleteApiKey,
  loadApiKeys: mocks.loadApiKeys,
  updateApiKey: mocks.updateApiKey,
}));

vi.mock("../../actions/app.actions", () => ({
  showSnackbar: mocks.showSnackbar,
  showErrorSnackbar: mocks.showErrorSnackbar,
}));

vi.mock("../../actions/openrouter.actions", () => ({
  getOpenRouterConfigForKey: () => undefined,
  loadOpenRouterModels: mocks.loadOpenRouterModels,
  setOpenRouterSearchQuery: mocks.setOpenRouterSearchQuery,
  toggleOpenRouterFavoriteModel: mocks.toggleOpenRouterFavoriteModel,
}));

vi.mock("../../utils/openai-realtime-test.utils", () => ({
  testOpenAIRealtimeConnection: mocks.testOpenAIRealtimeConnection,
}));

vi.mock("../../repos", () => ({
  getModelProviderRepo: () => ({
    supportsTranscriptionModels: true,
    supportsGenerativeTextModels: true,
    getTranscriptionModels: mocks.getTranscriptionModels,
    getGenerativeTextModels: mocks.getGenerativeTextModels,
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
        defaultMessage === "Select or type a model" &&
        mocks.translatedModelPlaceholder
          ? "Modell auswählen oder eingeben"
          : defaultMessage,
    }),
  };
});

vi.mock("./OpenRouterModelPicker", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./OpenRouterModelPicker")>();
  return {
    OpenRouterModelPicker: (
      props: ComponentProps<typeof actual.OpenRouterModelPicker>,
    ) =>
      mocks.renderRealOpenRouterPicker
        ? createElement(actual.OpenRouterModelPicker, props)
        : createElement("div", { "data-picker": "openrouter" }),
  };
});
vi.mock("./OpenRouterProviderRouting", () => ({
  OpenRouterProviderRouting: () => null,
}));
vi.mock("./HotkeySetting", () => ({ HotkeySetting: () => null }));
vi.mock("./OllamaModelPicker", () => ({
  OllamaModelPicker: () => createElement("div", { "data-picker": "ollama" }),
}));
vi.mock("./OpenAICompatibleModelPicker", () => ({
  OpenAICompatibleModelPicker: () =>
    createElement("div", { "data-picker": "openai-compatible" }),
}));

// Wraps the real config so most tests keep the real behaviour, and the
// mid-test test can hold testIntegration open to observe a card in flight.
vi.mock("./api-key-provider-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./api-key-provider-config")>();
  return {
    ...actual,
    getProviderFormConfig: (
      provider: Parameters<typeof actual.getProviderFormConfig>[0],
      context: Parameters<typeof actual.getProviderFormConfig>[1],
    ) => {
      const config = actual.getProviderFormConfig(provider, context);
      if (!mocks.holdTest) return config;
      return {
        ...config,
        testIntegration: () =>
          new Promise<boolean>((resolve) => {
            mocks.releaseTest?.();
            mocks.releaseTest = () => resolve(false);
          }),
      };
    },
  };
});

import { INITIAL_APP_STATE } from "../../state/app.state";
import {
  INITIAL_SETTINGS_STATE,
  type SettingsApiKey,
} from "../../state/settings.state";
import { produceAppState, useAppStore } from "../../store";
import { ThemeProvider } from "@mui/material";
import { theme } from "../../theme";
import { AIAgentModeConfiguration } from "./AIAgentModeConfiguration";
import { AIAgentModeDialog } from "./AIAgentModeDialog";
import { AIPostProcessingConfiguration } from "./AIPostProcessingConfiguration";
import { AIPostProcessingDialog } from "./AIPostProcessingDialog";
import { ApiKeyList } from "./ApiKeyList";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../../utils/custom-streaming.utils";

ensureUiHarness();

const groqKey: SettingsApiKey = {
  id: "key-groq",
  name: "Groq key",
  provider: "groq",
  createdAt: "2026-01-01T00:00:00.000Z",
  keySuffix: "abcd",
};

const openRouterKey: SettingsApiKey = {
  id: "key-openrouter",
  name: "OpenRouter key",
  provider: "openrouter",
  createdAt: "2026-01-02T00:00:00.000Z",
};

const seedApiKeys = (apiKeys: SettingsApiKey[]) => {
  produceAppState((draft) => {
    draft.settings = {
      ...INITIAL_SETTINGS_STATE,
      apiKeys,
      apiKeysStatus: "success",
    };
  });
};

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const metaButton = (name: string): HTMLElement => {
  const el = [...document.querySelectorAll<HTMLElement>("[aria-pressed]")].find(
    (candidate) => candidate.textContent?.includes(name),
  );
  if (!el) throw new Error(`Selection region not found for ${name}`);
  return el;
};

const labelledModelInput = (label: string): HTMLInputElement | undefined =>
  [...document.querySelectorAll<HTMLInputElement>("input")].find((input) => {
    const id = input.getAttribute("aria-labelledby");
    if (!id) return false;
    return document.getElementById(id)?.textContent === label;
  });

const testButton = (): HTMLButtonElement => {
  const el = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === "Test",
  );
  if (!el) throw new Error("Test button not found");
  return el;
};

describe("ApiKeyList", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useAppStore.setState(INITIAL_APP_STATE, true);
    setMatchMedia(false);
    vi.clearAllMocks();
    mocks.getTranscriptionModels.mockResolvedValue([]);
    mocks.getGenerativeTextModels.mockResolvedValue([]);
    mocks.renderRealOpenRouterPicker = false;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    useAppStore.setState(INITIAL_APP_STATE, true);
    container.remove();
    vi.useRealTimers();
  });

  const renderList = async (
    context: "transcription" | "post-processing" = "post-processing",
    selectedApiKeyId: string | null = "key-groq",
    compactCards = false,
  ) => {
    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(ApiKeyList, {
            selectedApiKeyId,
            onChange: mocks.onChange,
            context,
            compactCards,
          }),
        ),
      );
    });
    await flush();
  };

  it("names the API-key deletion confirmation from its rendered title", async () => {
    seedApiKeys([groqKey]);
    await renderList();

    const deleteTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete key"]',
    );
    expect(deleteTrigger).not.toBeNull();
    await act(async () => deleteTrigger?.click());

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialogAccessibleTitle(dialog!)).toBe("Delete API key");
    expect(mocks.deleteApiKey).not.toHaveBeenCalled();
  });

  it("mounts the real OpenRouter picker in API-mode post-processing configuration", async () => {
    const usableKey: SettingsApiKey = {
      ...openRouterKey,
      keyFull: FIXTURE_OPENROUTER_KEY,
      keySuffix: "fixture",
    };
    seedApiKeys([usableKey]);
    produceAppState((draft) => {
      draft.settings.aiPostProcessing = {
        ...draft.settings.aiPostProcessing,
        mode: "api",
        selectedApiKeyId: usableKey.id,
      };
      draft.settings.openRouterModelsStatus = "idle";
      draft.settings.openRouterModels = [];
    });
    mocks.renderRealOpenRouterPicker = true;

    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(AIPostProcessingConfiguration),
        ),
      );
    });
    await flush();
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    );
    expect(trigger).not.toBeNull();
    await act(async () => trigger!.click());
    expect(
      container.querySelector('input[aria-label="Search models..."]'),
    ).not.toBeNull();
  });

  it("mounts the real OpenRouter picker in API-mode agent configuration", async () => {
    const usableKey: SettingsApiKey = {
      ...openRouterKey,
      keyFull: FIXTURE_OPENROUTER_KEY,
      keySuffix: "fixture",
    };
    seedApiKeys([usableKey]);
    produceAppState((draft) => {
      draft.settings.agentMode = {
        ...draft.settings.agentMode,
        mode: "api",
        selectedApiKeyId: usableKey.id,
      };
      draft.settings.openRouterModelsStatus = "idle";
      draft.settings.openRouterModels = [];
    });
    mocks.renderRealOpenRouterPicker = true;

    await act(async () => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(AIAgentModeConfiguration),
        ),
      );
    });
    await flush();
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    );
    expect(trigger).not.toBeNull();
    await act(async () => trigger!.click());
    expect(
      container.querySelector('input[aria-label="Search models..."]'),
    ).not.toBeNull();
  });

  it("mounts the real OpenRouter picker only in post-processing context", async () => {
    const usableKey: SettingsApiKey = {
      ...openRouterKey,
      keyFull: FIXTURE_OPENROUTER_KEY,
      keySuffix: "fixture",
    };
    seedApiKeys([usableKey]);
    produceAppState((draft) => {
      draft.settings.openRouterModelsStatus = "idle";
      draft.settings.openRouterModels = [];
    });
    mocks.renderRealOpenRouterPicker = true;

    await renderList("post-processing", usableKey.id);
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    );
    expect(trigger).not.toBeNull();
    await act(async () => trigger!.click());
    expect(
      container.querySelector('input[aria-label="Search models..."]'),
    ).not.toBeNull();
    expect(mocks.loadOpenRouterModels).toHaveBeenCalledTimes(1);

    await renderList("transcription", usableKey.id);
    expect(
      container.querySelector('input[aria-label="Search models..."]'),
    ).toBeNull();
    expect(container.querySelector('button[aria-expanded="false"]')).toBeNull();
  });

  it.each([
    ["post-processing", "AI post processing"],
    ["agent-mode", "Assistant mode"],
  ] as const)(
    "%s dialog keeps its OpenRouter picker inside the route and restores focus on Escape",
    async (surface, title) => {
      const usableKey: SettingsApiKey = {
        ...openRouterKey,
        keyFull: FIXTURE_OPENROUTER_KEY,
        keySuffix: "fixture",
      };
      seedApiKeys([usableKey]);
      produceAppState((draft) => {
        draft.settings.openRouterModelsStatus = "success";
        draft.settings.openRouterModels = [
          {
            id: "fixture/provider-model",
            name: "Fixture provider model",
            context_length: 64000,
            pricing: { prompt: "0", completion: "0" },
          },
        ];
        if (surface === "post-processing") {
          draft.settings.aiPostProcessingDialogOpen = true;
          draft.settings.aiPostProcessing = {
            ...draft.settings.aiPostProcessing,
            mode: "api",
            selectedApiKeyId: usableKey.id,
          };
        } else {
          draft.settings.agentModeDialogOpen = true;
          draft.settings.agentMode = {
            ...draft.settings.agentMode,
            mode: "api",
            selectedApiKeyId: usableKey.id,
          };
        }
      });
      mocks.renderRealOpenRouterPicker = true;
      const DialogComponent =
        surface === "post-processing"
          ? AIPostProcessingDialog
          : AIAgentModeDialog;

      await act(async () => {
        root.render(
          createElement(
            ThemeProvider,
            { theme },
            createElement(DialogComponent),
          ),
        );
      });
      await flush();

      const parentDialog = [
        ...document.querySelectorAll<HTMLElement>('[role="dialog"]'),
      ].find((candidate) => candidate.textContent?.includes(title));
      expect(parentDialog).toBeDefined();
      const trigger = parentDialog!.querySelector<HTMLButtonElement>(
        'button[aria-expanded="false"]',
      );
      expect(trigger).not.toBeNull();
      await act(async () => trigger!.click());

      const search = parentDialog!.querySelector<HTMLInputElement>(
        'input[aria-label="Search models..."]',
      );
      expect(search).not.toBeNull();
      expect(document.activeElement).toBe(search);
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      await act(async () => search!.dispatchEvent(escape));

      expect(escape.defaultPrevented).toBe(true);
      expect(parentDialog!.isConnected).toBe(true);
      expect(
        parentDialog!.querySelector('input[aria-label="Search models..."]'),
      ).toBeNull();
      const restoredTrigger = parentDialog!.querySelector(
        'button[aria-expanded="false"]',
      );
      expect(restoredTrigger).not.toBeNull();
      expect(document.activeElement).toBe(restoredTrigger);
    },
  );

  it.each(["Edit key", "Delete key"])(
    "keeps the %s tooltip visible when the pointer leaves its focused button",
    async (label) => {
      seedApiKeys([groqKey]);
      await renderList();
      const button = container.querySelector<HTMLButtonElement>(
        `button[aria-label="${label}"]`,
      )!;
      const wrapper = button.parentElement!;
      vi.useFakeTimers();
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
        );
        button.focus();
      });
      await act(async () => vi.advanceTimersByTimeAsync(250));
      const tooltip = [...document.querySelectorAll('[role="tooltip"]')].find(
        (node) => node.textContent === label,
      );
      expect(tooltip).toBeDefined();
      act(() => {
        wrapper.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        wrapper.dispatchEvent(
          new MouseEvent("mouseout", {
            bubbles: true,
            relatedTarget: document.body,
          }),
        );
      });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(
        (tooltip?.firstElementChild as HTMLElement | undefined)?.style.opacity,
      ).toBe("1");
      const parentKeydown = vi.fn();
      document.addEventListener("keydown", parentKeydown);
      act(() =>
        button.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
      );
      expect(parentKeydown).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(button);
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(
        (tooltip?.firstElementChild as HTMLElement | undefined)?.style.opacity,
      ).toBe("0");
      document.removeEventListener("keydown", parentKeydown);
      act(() => button.blur());
      await act(async () => vi.advanceTimersByTimeAsync(300));
      act(() =>
        wrapper.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
      );
      await act(async () => vi.advanceTimersByTimeAsync(300));
      const hoveredTooltip = [
        ...document.querySelectorAll('[role="tooltip"]'),
      ].find((node) => node.textContent === label);
      expect(
        (hoveredTooltip?.firstElementChild as HTMLElement | undefined)?.style
          .opacity,
      ).toBe("1");
      act(() =>
        wrapper.dispatchEvent(
          new MouseEvent("mouseout", {
            bubbles: true,
            relatedTarget: document.body,
          }),
        ),
      );
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(
        (hoveredTooltip?.firstElementChild as HTMLElement | undefined)?.style
          .opacity,
      ).toBe("0");
    },
  );

  it("creates a transcription key and its model in one write", async () => {
    seedApiKeys([groqKey]);
    await renderList("transcription");
    const button = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (el) => el.textContent?.trim() === text,
      )!;
    await act(async () => button("Add another key").click());
    const provider = container.querySelector<HTMLElement>('[role="combobox"]')!;
    await act(async () =>
      provider.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    );
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((el) => el.textContent?.includes("AssemblyAI"))!;
    await act(async () => option.click());
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    const fill = (input: HTMLInputElement, value: string) => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      fill(
        container.querySelector<HTMLInputElement>(
          'input[placeholder="e.g., My API Key"]',
        )!,
        "Fixture key",
      );
      fill(
        container.querySelector<HTMLInputElement>('input[type="password"]')!,
        "fixture",
      );
      fill(
        container.querySelector<HTMLInputElement>(
          'input[placeholder="universal-3-5-pro"]',
        )!,
        "custom-model",
      );
    });
    await act(async () => button("Save").click());
    await flush();
    expect(mocks.createApiKey).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "assemblyai",
        transcriptionModel: "custom-model",
      }),
    );
    expect(mocks.updateApiKey).not.toHaveBeenCalled();
    expect(mocks.onChange).toHaveBeenCalledWith("new-key");
  });

  it.each(["add", "edit"] as const)(
    "prevents duplicate %s saves before rerender",
    async (mode) => {
      seedApiKeys([groqKey]);
      let finish!: () => void;
      if (mode === "add") {
        mocks.createApiKey.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = () => resolve({ id: "new-key" });
            }),
        );
      } else {
        mocks.updateApiKey.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        );
      }
      await renderList();
      const byText = (text: string) =>
        [...container.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent?.trim() === text,
        )!;
      if (mode === "add") {
        await act(async () => byText("Add another key").click());
        const name =
          container.querySelector<HTMLInputElement>('input[type="text"]')!;
        const key = container.querySelector<HTMLInputElement>(
          'input[type="password"]',
        )!;
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!;
        await act(async () => {
          setter.call(name, "Fixture key");
          name.dispatchEvent(new Event("input", { bubbles: true }));
          setter.call(key, "synthetic-value");
          key.dispatchEvent(new Event("input", { bubbles: true }));
        });
      } else {
        await act(async () =>
          container
            .querySelector<HTMLButtonElement>('button[aria-label="Edit key"]')!
            .click(),
        );
      }
      const save = byText("Save");
      expect(save.disabled).toBe(false);
      await act(async () => {
        save.click();
        save.click();
      });
      expect(
        mode === "add" ? mocks.createApiKey : mocks.updateApiKey,
      ).toHaveBeenCalledTimes(1);
      await act(async () => {
        finish();
        await Promise.resolve();
      });
    },
  );

  it.each(["edit", "attention"] as const)(
    "returns focus to the %s trigger after cancelling key editing",
    async (source) => {
      seedApiKeys([
        {
          ...groqKey,
          credentialStatus: "needs_reentry",
          credentialIssue: "legacy_encryption",
        },
      ]);
      await renderList();
      const trigger =
        source === "edit"
          ? container.querySelector<HTMLButtonElement>(
              'button[aria-label="Edit key"]',
            )!
          : [...container.querySelectorAll<HTMLButtonElement>("button")].find(
              (button) => button.textContent?.trim() === "Re-enter key",
            )!;
      expect(trigger).toBeTruthy();
      await act(async () => {
        trigger.focus();
        trigger.click();
      });
      const name = container.querySelector<HTMLInputElement>("input")!;
      expect(document.activeElement).toBe(name);
      const cancel = [
        ...container.querySelectorAll<HTMLButtonElement>("button"),
      ].find((button) => button.textContent?.trim() === "Cancel")!;
      await act(async () => {
        cancel.focus();
        cancel.click();
      });
      const returned =
        source === "edit"
          ? container.querySelector<HTMLButtonElement>(
              'button[aria-label="Edit key"]',
            )!
          : [...container.querySelectorAll<HTMLButtonElement>("button")].find(
              (button) => button.textContent?.trim() === "Re-enter key",
            )!;
      expect(document.activeElement).toBe(returned);
    },
  );

  it.each([false, true])(
    "returns focus after cancelling an add form, existing keys: %s",
    async (hasKeys) => {
      seedApiKeys(hasKeys ? [groqKey] : []);
      await renderList("post-processing", hasKeys ? "key-groq" : null);
      const label = hasKeys ? "Add another key" : "Add API key";
      const findButton = (text: string) =>
        [...container.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent?.trim() === text,
        )!;
      const trigger = findButton(label);
      await act(async () => {
        trigger.focus();
        trigger.click();
      });
      expect(document.activeElement).toBe(container.querySelector("input"));
      await act(async () => {
        const cancel = findButton("Cancel");
        cancel.focus();
        cancel.click();
      });
      expect(document.activeElement).toBe(findButton(label));
    },
  );

  it.each([false, true])(
    "does not steal focus moved elsewhere while saving: %s",
    async (moveFocus) => {
      seedApiKeys([groqKey, openRouterKey]);
      let finish!: () => void;
      mocks.updateApiKey.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      await renderList();
      const edit = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Edit key"]',
      )!;
      await act(async () => {
        edit.focus();
        edit.click();
      });
      const save = [
        ...container.querySelectorAll<HTMLButtonElement>("button"),
      ].find((button) => button.textContent?.trim() === "Save")!;
      await act(async () => {
        save.focus();
        save.click();
      });
      const other = container.querySelector<HTMLButtonElement>(
        '[data-api-key-id="key-openrouter"] button[aria-label="Edit key"]',
      )!;
      if (moveFocus)
        await act(async () => {
          other.focus();
        });
      await act(async () => {
        finish();
        await Promise.resolve();
      });
      if (moveFocus) {
        expect(document.activeElement).toBe(other);
      } else {
        const restored = container.querySelector<HTMLButtonElement>(
          '[data-api-key-id="key-groq"] button[aria-label="Edit key"]',
        );
        expect(document.activeElement).toBe(restored);
      }
    },
  );

  it("does not close a newer key editor when an earlier save finishes", async () => {
    seedApiKeys([groqKey, openRouterKey]);
    let finish!: () => void;
    mocks.updateApiKey.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await renderList();
    const first = container.querySelector<HTMLButtonElement>(
      '[data-api-key-id="key-groq"] button[aria-label="Edit key"]',
    )!;
    await act(async () => {
      first.focus();
      first.click();
    });
    const save = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Save")!;
    await act(async () => {
      save.focus();
      save.click();
    });
    const second = container.querySelector<HTMLButtonElement>(
      '[data-api-key-id="key-openrouter"] button[aria-label="Edit key"]',
    )!;
    await act(async () => {
      second.focus();
      second.click();
    });
    expect(
      container.querySelector<HTMLInputElement>("[data-api-key-form] input")
        ?.value,
    ).toBe("OpenRouter key");
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(
      container.querySelector<HTMLInputElement>("[data-api-key-form] input")
        ?.value,
    ).toBe("OpenRouter key");
  });

  it("does not close a reopened editor for the same key when its older save finishes", async () => {
    seedApiKeys([groqKey, openRouterKey]);
    let finish!: () => void;
    mocks.updateApiKey.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await renderList();
    const editFor = (id: string) =>
      container.querySelector<HTMLButtonElement>(
        `[data-api-key-id="${id}"] button[aria-label="Edit key"]`,
      )!;
    await act(async () => {
      editFor("key-groq").click();
    });
    const save = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Save")!;
    await act(async () => {
      save.focus();
      save.click();
    });
    await act(async () => {
      editFor("key-openrouter").click();
    });
    await act(async () => {
      editFor("key-groq").click();
    });
    const reopened = container.querySelector<HTMLInputElement>(
      "[data-api-key-form] input",
    )!;
    expect(reopened.value).toBe("Groq key");
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(
      container.querySelector<HTMLInputElement>("[data-api-key-form] input"),
    ).toBe(reopened);
  });

  it.each([false, true])(
    "respects focus during an asynchronous add save, moved: %s",
    async (moveFocus) => {
      seedApiKeys([groqKey]);
      let finish!: (value: { id: string }) => void;
      mocks.createApiKey.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await renderList();
      const byText = (text: string) =>
        [...container.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent?.trim() === text,
        )!;
      await act(async () => {
        byText("Add another key").click();
      });
      const name =
        container.querySelector<HTMLInputElement>('input[type="text"]')!;
      const key = container.querySelector<HTMLInputElement>(
        'input[type="password"]',
      )!;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      await act(async () => {
        setter.call(name, "Fixture key");
        name.dispatchEvent(new Event("input", { bubbles: true }));
        setter.call(key, "synthetic-value");
        key.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const save = byText("Save");
      expect(save.disabled).toBe(false);
      await act(async () => {
        save.focus();
        save.click();
      });
      const other = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Edit key"]',
      )!;
      if (moveFocus)
        await act(async () => {
          other.focus();
        });
      await act(async () => {
        finish({ id: "new-key" });
        await Promise.resolve();
      });
      expect(document.activeElement).toBe(
        moveFocus ? other : byText("Add another key"),
      );
    },
  );

  it.each([false, true])(
    "keeps failed edit retry usable without stealing moved focus: %s",
    async (moveFocus) => {
      seedApiKeys([groqKey, openRouterKey]);
      let fail!: (error: Error) => void;
      mocks.updateApiKey.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      try {
        await renderList();
        const edit = container.querySelector<HTMLButtonElement>(
          'button[aria-label="Edit key"]',
        )!;
        await act(async () => {
          edit.click();
        });
        const save = [
          ...container.querySelectorAll<HTMLButtonElement>("button"),
        ].find((button) => button.textContent?.trim() === "Save")!;
        await act(async () => {
          save.focus();
          save.click();
        });
        const other = container.querySelector<HTMLButtonElement>(
          '[data-api-key-id="key-openrouter"] button[aria-label="Edit key"]',
        )!;
        if (moveFocus)
          await act(async () => {
            other.focus();
          });
        await act(async () => {
          fail(new Error("synthetic failure"));
          await Promise.resolve();
        });
        expect(save.disabled).toBe(false);
        expect(document.activeElement).toBe(moveFocus ? other : save);
        mocks.updateApiKey.mockResolvedValueOnce();
        await act(async () => {
          save.click();
          await Promise.resolve();
        });
        expect(mocks.updateApiKey).toHaveBeenCalledTimes(2);
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it.each([false, true])(
    "keeps failed add retry usable without stealing moved focus: %s",
    async (moveFocus) => {
      seedApiKeys([groqKey]);
      let fail!: (error: Error) => void;
      mocks.createApiKey.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      );
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      try {
        await renderList();
        const byText = (text: string) =>
          [...container.querySelectorAll<HTMLButtonElement>("button")].find(
            (button) => button.textContent?.trim() === text,
          )!;
        await act(async () => {
          byText("Add another key").click();
        });
        const name =
          container.querySelector<HTMLInputElement>('input[type="text"]')!;
        const key = container.querySelector<HTMLInputElement>(
          'input[type="password"]',
        )!;
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!;
        await act(async () => {
          setter.call(name, "Fixture key");
          name.dispatchEvent(new Event("input", { bubbles: true }));
          setter.call(key, "synthetic-value");
          key.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const save = byText("Save");
        await act(async () => {
          save.focus();
          save.click();
        });
        const other = container.querySelector<HTMLButtonElement>(
          'button[aria-label="Edit key"]',
        )!;
        if (moveFocus)
          await act(async () => {
            other.focus();
          });
        await act(async () => {
          fail(new Error("synthetic failure"));
          await Promise.resolve();
        });
        expect(save.disabled).toBe(false);
        expect(document.activeElement).toBe(moveFocus ? other : save);
        mocks.createApiKey.mockResolvedValueOnce({ id: "new-key" });
        await act(async () => {
          save.click();
          await Promise.resolve();
        });
        expect(mocks.createApiKey).toHaveBeenCalledTimes(2);
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it("does not steal focus from help inside an editor when a save fails", async () => {
    const key: SettingsApiKey = {
      ...groqKey,
      id: "compatible-key",
      provider: "openai-compatible",
      baseUrl: "https://example.invalid",
    };
    seedApiKeys([key]);
    let fail!: (error: Error) => void;
    mocks.updateApiKey.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    try {
      await renderList();
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>('button[aria-label="Edit key"]')!
          .click(),
      );
      const save = [
        ...container.querySelectorAll<HTMLButtonElement>("button"),
      ].find((button) => button.textContent?.trim() === "Save")!;
      const help = container.querySelector<HTMLButtonElement>(
        'button[aria-label="About the /v1 path setting"]',
      )!;
      await act(async () => {
        save.focus();
        save.click();
      });
      expect(save.disabled).toBe(true);
      expect(help.disabled).toBe(false);
      await act(async () => help.focus());
      await act(async () => {
        fail(new Error("synthetic failure"));
        await Promise.resolve();
      });
      expect(save.disabled).toBe(false);
      expect(document.activeElement).toBe(help);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("renders the shared empty frame and opens the add card from its one action", async () => {
    seedApiKeys([]);
    await renderList("post-processing", null);

    const empty = container.querySelector("[data-empty-state]");
    expect(empty).not.toBeNull();
    expect(empty?.querySelector("h2")?.textContent).toBe("No API keys yet");

    const add = [...empty!.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Add API key",
    );
    expect(add).toBeDefined();
    await act(async () => {
      add!.click();
    });
    await flush();

    // The card form replaces the empty frame once the action fires.
    expect(container.querySelector("[data-empty-state]")).toBeNull();
  });

  it("keeps the card header a flat accessibility tree: selection region has no interactive descendants", async () => {
    seedApiKeys([groqKey, openRouterKey]);
    await renderList("post-processing");

    const regions = [
      ...document.querySelectorAll<HTMLElement>("[aria-pressed]"),
    ];
    expect(regions).toHaveLength(2);
    for (const region of regions) {
      // A real <button type="button">, not a div with role="button". Enter and
      // Space activation, Space not scrolling the page, and form participation
      // come from the element, so there is no keydown handler to keep in sync.
      expect(region.tagName).toBe("BUTTON");
      expect(region.getAttribute("type")).toBe("button");
      expect(region.getAttribute("role")).toBeNull();
      // WCAG 4.1.2: an interactive container must not nest other
      // interactive controls — the regression this redesign fixed.
      expect(
        region.querySelector("button, input, select, textarea, a, [role]"),
      ).toBeNull();
    }
  });

  it.each([
    ["idle", "Loading API keys…"],
    ["loading", "Loading API keys…"],
    ["error", "Failed to load API keys"],
    ["success", "No API keys yet"],
  ] as const)(
    "renders the %s state when there are no keys",
    async (status, message) => {
      seedApiKeys([]);
      produceAppState((draft) => {
        draft.settings.apiKeysStatus = status;
      });
      await renderList("transcription", null);

      expect(container.textContent).toContain(message);
      expect(container.querySelector("[aria-pressed]")).toBeNull();
    },
  );

  it("allows long key names to wrap within the selection region", async () => {
    const longName = "long-key-name".repeat(20);
    seedApiKeys([{ ...groqKey, name: longName }, openRouterKey]);
    await renderList("transcription", "key-groq", true);

    const region = metaButton(longName);
    const grid = region.closest(".MuiPaper-root")?.parentElement;
    expect(grid).toBeDefined();
    expect(getComputedStyle(grid!).display).toBe("grid");
    expect(getComputedStyle(grid!).gridTemplateColumns).toContain("auto-fit");
    // The 180px basis now lives in the row-layout media rule, which jsdom
    // does not evaluate. The breakpoint split is asserted separately.
    expect(getComputedStyle(region).flexBasis).toBe("auto");
    expect(getComputedStyle(region.parentElement!).flexWrap).toBe("wrap");
    const name = [...region.querySelectorAll<HTMLElement>("p")].find(
      (element) => element.textContent === longName,
    );
    expect(name).toBeDefined();
    expect(getComputedStyle(name!).overflowWrap).toBe("anywhere");
    expect(getComputedStyle(name!).minWidth).toBe("0px");
    expect(testButton().closest("[aria-pressed]")).toBeNull();
  });

  it("allows the single-column grid and attention message to shrink and wrap", async () => {
    seedApiKeys([
      {
        ...groqKey,
        keyFull: null,
        credentialStatus: "needs_reentry",
        credentialIssue: "legacy_encryption",
      },
    ]);
    await renderList("transcription", "key-groq");
    const region = metaButton("Groq key");
    const card = region.closest(".MuiPaper-root")!;
    const grid = card.parentElement!;
    expect(getComputedStyle(grid).gridTemplateColumns).toBe("minmax(0, 1fr)");
    const alert = card.querySelector('[role="alert"]')!;
    const message = alert.querySelector(".MuiAlert-message")!;
    expect(getComputedStyle(alert).flexWrap).toBe("wrap");
    expect(getComputedStyle(message).flexBasis).toBe("120px");
  });

  it("keeps the hover surface inside the card's gutter on the actions side", async () => {
    seedApiKeys([groqKey, openRouterKey]);
    await renderList("post-processing", "key-groq");

    // The hover highlight is the selection region's own box, so where that
    // box ends is where the highlight ends. It outdents into the card's
    // padding on the left, top and bottom so the name still starts on the
    // card's content edge; on the right its neighbour is the actions column
    // rather than card padding, so a negative margin there pushed the
    // highlight across the row gap and left it sitting on the Test button.
    // jsdom paints nothing, so the assertion is on the box the background
    // fills rather than on the pixels.
    // Theme spacing arrives as `calc(-1 * var(--app-spacing))`, so the edges
    // are read for their sign rather than parsed as pixels.
    const outdented = (value: string): boolean => {
      const trimmed = value.trim();
      return trimmed.startsWith("calc(-") || trimmed.startsWith("-");
    };

    const region = metaButton("Groq key");
    const style = getComputedStyle(region);
    expect(outdented(style.marginLeft)).toBe(true);
    expect(outdented(style.marginTop)).toBe(true);
    expect(outdented(style.marginBottom)).toBe(true);
    expect(outdented(style.marginRight)).toBe(false);
  });

  it("exposes selection state on the selection region via aria-pressed", async () => {
    seedApiKeys([groqKey, openRouterKey]);
    await renderList("post-processing", "key-groq");

    expect(metaButton("Groq key").getAttribute("aria-pressed")).toBe("true");
    expect(metaButton("OpenRouter key").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("activates the selection region through the native button, and only there", async () => {
    seedApiKeys([groqKey, openRouterKey]);
    await renderList("post-processing", "key-groq");
    mocks.onChange.mockClear();

    // Keyboard activation is the browser's job for a native button, which is
    // why the element is one. jsdom does not implement the Enter and Space
    // default actions, so the assertion is on the element that gets them
    // rather than on a hand-rolled keydown handler.
    const region = metaButton("OpenRouter key");
    expect(region.tagName).toBe("BUTTON");
    await act(async () => {
      region.click();
    });
    expect(mocks.onChange).toHaveBeenCalledWith("key-openrouter");

    // The Test button is a sibling, never inside the selection region, so a
    // tap meant for the field cluster cannot re-select the key.
    expect(testButton().closest("[aria-pressed]")).toBeNull();
  });

  it("keeps the selection region focusable while the card is mid-test, and inert", async () => {
    seedApiKeys([groqKey]);
    await renderList("post-processing", "key-groq");

    expect(metaButton("Groq key").hasAttribute("disabled")).toBe(false);

    // Hold the integration test open so the card is observably in flight.
    mocks.holdTest = true;

    await act(async () => {
      testButton().click();
    });
    await flush();

    // The action buttons are disabled here, so the selection region has to be
    // inert too, or a card whose test is in flight still toggles the active
    // key. It is `aria-disabled` rather than `disabled` so it keeps its place in
    // the tab order: a natively disabled button is removed from it and blurs
    // itself if it held focus, which dropped a keyboard user back to `<body>`
    // and sent their next Tab to the top of the settings page.
    const region = metaButton("Groq key") as HTMLButtonElement;
    expect(region.getAttribute("aria-disabled")).toBe("true");
    expect(region.hasAttribute("disabled")).toBe(false);
    expect(region.disabled).toBe(false);

    region.focus();
    expect(document.activeElement).toBe(region);

    mocks.onChange.mockClear();
    region.click();
    expect(mocks.onChange).not.toHaveBeenCalled();
    // Clicking an inert region must not move focus off it either.
    expect(document.activeElement).toBe(region);

    await act(async () => {
      mocks.releaseTest?.();
    });
    await flush();
    mocks.holdTest = false;
    mocks.releaseTest = null;

    expect(metaButton("Groq key").getAttribute("aria-disabled")).toBe("false");
  });

  it("gives the selection region a width basis only in the row layout", async () => {
    seedApiKeys([groqKey]);
    await renderList("transcription", "key-groq");

    // jsdom runs no layout, so the breakpoint split is read from the emitted
    // sheet. A 180px basis inside the xs column would set a height instead of
    // a width, so the base rule has to release it.
    const generatedStyles = Array.from(
      document.querySelectorAll("style[data-emotion]"),
      (style) => style.textContent ?? "",
    ).join("\n");
    const buttonClass = [...metaButton("Groq key").classList].find((name) =>
      name.startsWith("css-"),
    );
    expect(buttonClass).toBeDefined();

    const rule = (query: string) =>
      new RegExp(`@media \\(${query}\\)\\{\\.${buttonClass}\\{([^}]*)\\}`).exec(
        generatedStyles,
      )?.[1];

    expect(rule("min-width:0px")).toMatch(/flex:\s*0 0 auto/);
    expect(rule("min-width:600px")).toMatch(/flex:\s*1 1 180px/);
  });

  it("captions the model section so the input has a real label", async () => {
    seedApiKeys([openRouterKey]);
    await renderList("post-processing", "key-openrouter");

    const captions = [...document.querySelectorAll("h3, h6, p")].map(
      (el) => el.textContent,
    );
    expect(captions).toContain("Post-processing model");
    expect(document.querySelector("h3")?.textContent).toBe(
      "Post-processing model",
    );
    expect(document.querySelector('[data-picker="openrouter"]')).not.toBeNull();
  });

  it("renders the generic picker's section only when the provider has models", async () => {
    mocks.getTranscriptionModels.mockResolvedValue(["whisper-large-v3"]);
    seedApiKeys([groqKey]);
    await renderList("transcription", "key-groq");

    const caption = [...document.querySelectorAll("*")].find(
      (el) =>
        el.children.length === 0 && el.textContent === "Transcription model",
    );
    expect(caption).toBeDefined();

    const input = labelledModelInput("Transcription model");
    expect(input).toBeDefined();
    expect(input?.getAttribute("aria-label")).toBeNull();
  });

  it.each([
    { context: "transcription" as const, label: "Transcription model" },
    { context: "post-processing" as const, label: "Post-processing model" },
  ])(
    "names the generic model suggestion list in $context",
    async ({ context, label }) => {
      mocks.getTranscriptionModels.mockResolvedValue(["whisper-large-v3"]);
      mocks.getGenerativeTextModels.mockResolvedValue(["fixture-model"]);
      seedApiKeys([groqKey]);
      await renderList(context, "key-groq");

      const input = labelledModelInput(label)!;
      act(() => {
        input.focus();
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      const listbox = document.querySelector<HTMLElement>('[role="listbox"]');
      expect(listbox).not.toBeNull();
      const sectionLabelId = input.getAttribute("aria-labelledby");
      expect(sectionLabelId).toBeTruthy();
      expect(document.getElementById(sectionLabelId!)?.textContent).toBe(label);
      expect(listbox?.getAttribute("aria-labelledby")).toBe(sectionLabelId);
      expect(listbox?.getAttribute("aria-label")).toBeNull();
    },
  );

  it("uses the translated generic model input placeholder", async () => {
    mocks.translatedModelPlaceholder = true;
    try {
      mocks.getTranscriptionModels.mockResolvedValue(["whisper-large-v3"]);
      seedApiKeys([groqKey]);
      await renderList("transcription", "key-groq");
      expect(labelledModelInput("Transcription model")?.placeholder).toBe(
        "Modell auswählen oder eingeben",
      );
    } finally {
      mocks.translatedModelPlaceholder = false;
    }
  });

  it("hides the generic picker section entirely when no models are available", async () => {
    mocks.getTranscriptionModels.mockResolvedValue([]);
    seedApiKeys([groqKey]);
    await renderList("transcription", "key-groq");

    const captions = [...document.querySelectorAll("*")].filter(
      (el) =>
        el.children.length === 0 && el.textContent === "Transcription model",
    );
    expect(captions).toHaveLength(0);
    expect(
      document.querySelector('input[aria-label="Transcription model"]'),
    ).toBeNull();
  });

  it("flags migrated legacy keys needing re-entry, skips model fetches, and disables Test", async () => {
    const legacyKey: SettingsApiKey = {
      ...groqKey,
      id: "key-legacy-groq",
      keyFull: null,
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
    };
    seedApiKeys([legacyKey]);
    await renderList("transcription", "key-legacy-groq");

    expect(document.body.textContent).toContain("Re-enter key");
    expect(document.body.textContent).toContain(
      "This key was imported from Voquill's older encryption format and could not be unlocked. Enter your key again to re-encrypt it with mausVoice.",
    );
    // Unusable migrated key must not auto-fetch remote model lists.
    expect(mocks.getTranscriptionModels).not.toHaveBeenCalled();

    const testButton = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Test",
    ) as HTMLButtonElement | undefined;
    expect(testButton?.disabled).toBe(true);
  });

  it("lets optional-key providers in needs_reentry clear the unreadable secret via Use without key", async () => {
    const legacyOllama: SettingsApiKey = {
      id: "key-legacy-ollama",
      name: "Local Ollama",
      provider: "ollama",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: null,
      baseUrl: "http://127.0.0.1:11434",
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
    };
    seedApiKeys([legacyOllama]);
    await renderList("post-processing", "key-legacy-ollama");

    const editButton = document
      .querySelector("svg.lucide-pencil")
      ?.closest("button") as HTMLButtonElement | null;
    expect(editButton).not.toBeNull();
    await act(async () => {
      editButton?.click();
      await Promise.resolve();
    });

    const keylessButton = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Use without key");
    expect(keylessButton).toBeDefined();

    await act(async () => {
      keylessButton?.click();
      await Promise.resolve();
    });
    expect(mocks.updateApiKey).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "key-legacy-ollama",
        key: "",
      }),
    );
  });

  it("keeps the edit form Test button disabled for needs_reentry keys until a replacement key is entered", async () => {
    const legacyCompatible: SettingsApiKey = {
      id: "key-legacy-compatible",
      name: "Custom OpenAI",
      provider: "openai-compatible",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: null,
      baseUrl: "https://example.invalid/v1",
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
    };
    seedApiKeys([legacyCompatible]);
    await renderList("post-processing", "key-legacy-compatible");

    const editButton = document
      .querySelector("svg.lucide-pencil")
      ?.closest("button") as HTMLButtonElement | null;
    expect(editButton).not.toBeNull();
    await act(async () => {
      editButton?.click();
      await Promise.resolve();
    });

    const editTestButton = () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Test",
      );
    expect(editTestButton()?.disabled).toBe(true);

    const passwordInput = document.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    expect(passwordInput).not.toBeNull();
    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      nativeValueSetter?.call(passwordInput, `${"sk"}-reentered-123`);
      passwordInput?.dispatchEvent(new Event("input", { bubbles: true }));
      passwordInput?.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(editTestButton()?.disabled).toBe(false);
  });

  it("blocks save and test for invalid JSON drafts without discarding them on other edits", async () => {
    const customKey: SettingsApiKey = {
      id: "key-custom-websocket",
      name: "Custom speech service",
      provider: "custom-websocket",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: "custom-api-key",
      customStreamingConfig: DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
    };
    seedApiKeys([customKey]);
    await renderList("transcription", customKey.id);

    const editButton = container
      .querySelector("svg.lucide-pencil")
      ?.closest("button") as HTMLButtonElement | null;
    expect(editButton).not.toBeNull();
    await act(async () => editButton?.click());

    const section = (title: string) =>
      [
        ...container.querySelectorAll<HTMLButtonElement>(
          "button[aria-expanded]",
        ),
      ].find((button) => button.textContent?.includes(title));
    await act(async () => section("Session initialization")?.click());

    const field = (labelText: string) => {
      const label = [
        ...container.querySelectorAll<HTMLLabelElement>("label"),
      ].find((candidate) => candidate.textContent?.includes(labelText));
      return label ? document.getElementById(label.htmlFor) : null;
    };
    const setFieldValue = (
      element: HTMLInputElement | HTMLTextAreaElement,
      value: string,
    ) => {
      const prototype =
        element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      act(() => {
        Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
          element,
          value,
        );
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };

    const payload = field("Initialization payload") as HTMLTextAreaElement;
    expect(payload).not.toBeNull();
    setFieldValue(payload, "{");
    expect(container.textContent).toContain(
      "Enter valid JSON before saving or testing this provider.",
    );
    const action = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === label,
      );
    expect(action("Save")?.disabled).toBe(true);
    expect(action("Test")?.disabled).toBe(true);

    await act(async () => section("Model and audio")?.click());
    const model = field("Model identifier") as HTMLInputElement;
    expect(model).not.toBeNull();
    setFieldValue(model, "custom-model");
    expect(payload.value).toBe("{");
    expect(container.textContent).toContain(
      "Enter valid JSON before saving or testing this provider.",
    );
    expect(container.textContent).toContain(
      "Enter valid JSON before saving or testing this provider.",
    );

    setFieldValue(payload, "{}");
    expect(container.textContent).not.toContain(
      "Enter valid JSON before saving or testing this provider.",
    );
    expect(action("Save")?.disabled).toBe(false);
    expect(action("Test")?.disabled).toBe(false);
  });

  it("blocks the add form while a custom JSON draft is invalid", async () => {
    seedApiKeys([]);
    await renderList("transcription", null);
    const addButton = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Add API key");
    expect(addButton).toBeDefined();
    await act(async () => addButton?.click());

    const keyNameLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) => label.textContent?.includes("Key name"));
    const keyName = document.getElementById(
      keyNameLabel?.htmlFor ?? "",
    ) as HTMLInputElement;
    expect(keyName).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(keyName, "Custom speech service");
      keyName.dispatchEvent(new Event("input", { bubbles: true }));
      keyName.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const providerSelect =
      container.querySelector<HTMLElement>("[role=combobox]");
    expect(providerSelect).not.toBeNull();
    await act(async () => {
      providerSelect?.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
    });
    const customOption = [
      ...document.querySelectorAll<HTMLElement>("li[role=option]"),
    ].find((option) => option.textContent?.includes("Custom WebSocket"));
    expect(customOption).toBeDefined();
    await act(async () => customOption?.click());
    expect(
      container.querySelector<HTMLInputElement>('input[type="password"]')
        ?.required,
    ).toBe(true);
    const initialSave = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Save");
    expect(initialSave?.disabled).toBe(true);

    const section = [
      ...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
    ].find((button) => button.textContent?.includes("Session initialization"));
    expect(section).toBeDefined();
    await act(async () => section?.click());
    const payloadLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) => label.textContent?.includes("Initialization payload"));
    const payload = document.getElementById(
      payloadLabel?.htmlFor ?? "",
    ) as HTMLTextAreaElement;
    expect(payload).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(payload, "{");
      payload.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain(
      "Enter valid JSON before saving or testing this provider.",
    );
    const save = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Save");
    expect(save?.disabled).toBe(true);
  });

  it("requires an effective key when an edit enables authentication", async () => {
    const customKey: SettingsApiKey = {
      id: "key-custom-keyless",
      name: "Keyless custom service",
      provider: "custom-websocket",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: null,
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
      customStreamingConfig: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
        endpointUrl: "wss://speech.example.test/transcribe",
        auth: { type: "none" },
      },
    };
    seedApiKeys([customKey]);
    await renderList("transcription", customKey.id);

    const editButton = container
      .querySelector("svg.lucide-pencil")
      ?.closest("button") as HTMLButtonElement | null;
    await act(async () => editButton?.click());
    expect(
      [...container.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Use without key",
      ),
    ).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>('input[type="password"]')
        ?.required,
    ).toBe(false);
    const section = [
      ...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
    ].find((button) => button.textContent?.includes("Authentication"));
    await act(async () => section?.click());
    const authMethod = [
      ...container.querySelectorAll<HTMLElement>("[role=combobox]"),
    ].find((control) =>
      control
        .closest(".MuiFormControl-root")
        ?.textContent?.includes("Authentication method"),
    );
    await act(async () => {
      authMethod?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      authMethod?.click();
    });
    const bearer = [
      ...document.querySelectorAll<HTMLElement>("li[role=option]"),
    ].find((option) => option.textContent?.trim() === "Bearer authorization");
    await act(async () => bearer?.click());

    const apiKeyInput = container.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    expect(apiKeyInput?.required).toBe(true);
    const save = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Save");
    expect(save?.disabled).toBe(true);
    await act(async () => save?.click());

    expect(mocks.showErrorSnackbar).not.toHaveBeenCalled();
    expect(mocks.updateApiKey).not.toHaveBeenCalled();
  });

  it("does not offer keyless reset for an authenticated custom provider", async () => {
    const customKey: SettingsApiKey = {
      id: "key-authenticated-custom",
      name: "Authenticated custom service",
      provider: "custom-websocket",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: null,
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
      customStreamingConfig: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
        endpointUrl: "wss://speech.example.test/transcribe",
        auth: { type: "bearer" },
      },
    };
    seedApiKeys([customKey]);
    await renderList("transcription", customKey.id);
    const editButton = container
      .querySelector("svg.lucide-pencil")
      ?.closest("button") as HTMLButtonElement | null;
    await act(async () => editButton?.click());

    expect(
      [...container.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Use without key",
      ),
    ).toBe(false);
  });

  it("validates WebSocket subprotocol auth against the key being saved", async () => {
    const customKey: SettingsApiKey = {
      id: "key-custom-subprotocol",
      name: "Custom service",
      provider: "custom-websocket",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: "valid-key",
      customStreamingConfig: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
        endpointUrl: "wss://speech.example.test/transcribe",
        auth: { type: "subprotocol", protocolPrefix: "" },
      },
    };
    seedApiKeys([customKey]);
    await renderList("transcription", customKey.id);
    const editButton = container
      .querySelector("svg.lucide-pencil")
      ?.closest("button") as HTMLButtonElement | null;
    await act(async () => editButton?.click());

    const password = container.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    expect(password).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(password, "bad key");
      password?.dispatchEvent(new Event("input", { bubbles: true }));
      password?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const save = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent?.trim() === "Save");
    await act(async () => save?.click());

    expect(mocks.showErrorSnackbar).toHaveBeenCalledWith(
      "The API key cannot be used as a WebSocket subprotocol.",
    );
    expect(mocks.updateApiKey).not.toHaveBeenCalled();
  });

  it("tests a Realtime configuration without requiring unsaved HTTP baseUrl changes", async () => {
    const compatibleKey: SettingsApiKey = {
      id: "key-openai-realtime-edit",
      name: "Local Realtime server",
      provider: "openai-compatible",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: "valid-key",
      baseUrl: "http://localhost:8080",
      customStreamingConfig: {
        protocol: "openai-realtime",
        endpointUrl:
          "wss://speech.example.test/v1/realtime?intent=transcription",
        model: "gpt-4o-transcribe",
        sampleRate: 24_000,
        auth: { type: "bearer" },
        connectionTimeoutMs: 5_000,
      },
    };
    seedApiKeys([compatibleKey]);
    await renderList("transcription", compatibleKey.id);

    const editButton = container
      .querySelector("svg.lucide-pencil")
      ?.closest("button") as HTMLButtonElement | null;
    await act(async () => editButton?.click());
    const baseUrlLabel = [
      ...container.querySelectorAll<HTMLLabelElement>("label"),
    ].find((label) => label.textContent?.includes("Base URL"));
    const baseUrl = document.getElementById(
      baseUrlLabel?.htmlFor ?? "",
    ) as HTMLInputElement;
    expect(baseUrl).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(baseUrl, "http://localhost:9000");
      baseUrl.dispatchEvent(new Event("input", { bubbles: true }));
      baseUrl.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await act(async () => testButton().click());
    expect(mocks.testOpenAIRealtimeConnection).toHaveBeenCalledOnce();
    expect(mocks.showErrorSnackbar).not.toHaveBeenCalledWith(
      "Save endpoint URL changes before testing them.",
    );
  });

  it("shows Azure keys missing both region and baseUrl in both lists so they can be repaired or deleted", async () => {
    const incompleteAzure: SettingsApiKey = {
      id: "key-azure-incomplete",
      name: "Broken Azure Key",
      provider: "azure",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: null,
      azureRegion: null,
      baseUrl: null,
      credentialStatus: "invalid_format",
      credentialIssue: "missing_region",
    };
    const speechAzure: SettingsApiKey = {
      id: "key-azure-speech",
      name: "Azure Speech",
      provider: "azure",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: "azure-speech-key",
      azureRegion: "eastus",
      baseUrl: null,
      credentialStatus: "usable",
      credentialIssue: null,
    };
    const openAiAzure: SettingsApiKey = {
      id: "key-azure-openai",
      name: "Azure OpenAI",
      provider: "azure",
      createdAt: "2026-01-01T00:00:00.000Z",
      keyFull: "azure-openai-key",
      azureRegion: null,
      baseUrl: "https://my-resource.openai.azure.com",
      credentialStatus: "usable",
      credentialIssue: null,
    };
    seedApiKeys([incompleteAzure, speechAzure, openAiAzure]);

    await renderList("transcription", null);
    expect(document.body.textContent).toContain("Broken Azure Key");
    expect(document.body.textContent).toContain("Azure Speech");
    expect(document.body.textContent).not.toContain("Azure OpenAI");
    expect(document.querySelector("svg.lucide-pencil")).not.toBeNull();
    expect(document.querySelector("svg.lucide-trash2")).not.toBeNull();

    await renderList("post-processing", null);
    expect(document.body.textContent).toContain("Broken Azure Key");
    expect(document.body.textContent).toContain("Azure OpenAI");
    expect(document.body.textContent).not.toContain("Azure Speech");
    expect(document.querySelector("svg.lucide-pencil")).not.toBeNull();
    expect(document.querySelector("svg.lucide-trash2")).not.toBeNull();
  });
});

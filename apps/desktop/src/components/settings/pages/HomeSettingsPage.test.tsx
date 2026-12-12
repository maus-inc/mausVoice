// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The card's key names come from the platform's defaults, so this pins the
// platform rather than letting jsdom pick one.
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import type { ApiKeyProvider } from "@maus-inc/types";
import { ThemeProvider } from "@mui/material";
import { theme } from "../../../theme";
import { INITIAL_APP_STATE } from "../../../state/app.state";
import { setAppState } from "../../../store";
import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../../test/helpers/dom";
import { seedManualStyles } from "../../../../test/helpers/tone-test.utils";
import en from "../../../i18n/locales/en.json";
import { YourModelsCard } from "../home/YourModelsCard";
import HomeSettingsPage from "./HomeSettingsPage";

ensureUiHarness();

const LocationProbe = () => {
  const location = useLocation();
  return createElement(
    "output",
    { id: "location" },
    `${location.pathname}${location.hash}`,
  );
};

/**
 * The overview's job is to answer from the store and then hand off, so these
 * tests read what a person would read — the rows — and check that each one
 * points at the page that owns the setting it reports.
 */
describe("HomeSettingsPage", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () =>
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(
              MemoryRouter,
              { initialEntries: ["/dashboard/settings/home"] },
              createElement(
                Routes,
                null,
                createElement(Route, {
                  path: "*",
                  element: createElement(
                    "div",
                    null,
                    createElement(HomeSettingsPage),
                    createElement(LocationProbe),
                  ),
                }),
              ),
            ),
          ),
        ),
      );
    });

  const row = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(title),
    );

  // A card's rows are buttons; the link on its heading is an anchor.
  const link = (title: string) =>
    Array.from(container.querySelectorAll("a")).find((anchor) =>
      anchor.textContent?.includes(title),
    );

  const click = (element: Element) =>
    act(() => {
      (element as HTMLElement).click();
    });

  const location = () =>
    requireElement(container.querySelector("#location"), "the location probe")
      .textContent;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.hotkeysStatus = "success";
    setAppState(state, true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lands on the two cards the overview is made of", () => {
    render();

    expect(container.textContent).toContain("Shortcuts");
    expect(container.textContent).toContain("Your models");
    expect(container.textContent).toContain("All shortcuts");
    expect(container.textContent).toContain("Manage models");
  });

  it("reports the bound combo, and says so when nothing is bound", () => {
    render();

    // Dictation runs on a platform default before any key is customised, so
    // the row reports one; the dictionary key is bound to nothing on a fresh
    // install, and an empty control would read as a broken row rather than an
    // unset one.
    expect(row("Hold to dictate")?.textContent).toContain("Ctrl");
    expect(row("Add to dictionary")?.textContent).toContain("Not set");
  });

  it("shows the chat key only while there is an assistant to open", () => {
    render();

    // No assistant mode, no chat window: a key that opens nothing is not a
    // shortcut, it is a question the person then has to go and answer.
    expect(row("Open chat")).toBeUndefined();

    act(() => {
      setAppState((state) => ({
        ...state,
        local: { ...state.local, assistantModeEnabled: true },
      }));
    });

    expect(row("Open chat")?.textContent).toContain("Not set");
  });

  it("adds the style keys only while styling is manual", () => {
    render();
    expect(row("Next writing style")).toBeUndefined();

    act(() => {
      seedManualStyles("default");
      setAppState((state) => ({
        ...state,
        settings: { ...state.settings, hotkeysStatus: "success" },
      }));
    });
    expect(row("Previous writing style")).not.toBeUndefined();
    expect(row("Next writing style")).not.toBeUndefined();
  });

  it("opens the shortcut editor for the previous and next style keys", () => {
    seedManualStyles("default");
    setAppState((state) => ({
      ...state,
      settings: { ...state.settings, hotkeysStatus: "success" },
    }));
    render();
    click(
      requireElement(row("Previous writing style"), "the previous style row"),
    );
    expect(location()).toBe(
      "/dashboard/settings/shortcuts#setting-hotkey_shortcuts",
    );
    click(requireElement(row("Next writing style"), "the next style row"));
    expect(location()).toBe(
      "/dashboard/settings/shortcuts#setting-hotkey_shortcuts",
    );
  });

  it("keeps the explanation behind a hover rather than under the row", () => {
    render();

    // The card names the key and shows it. What the key does is a sentence, and
    // a card of sentences is what "too many subtexts" looked like.
    expect(row("Hold to dictate")?.textContent).not.toContain(
      "release to transcribe",
    );
  });

  it("attaches the explanation to the row, so keyboard focus finds it", () => {
    // The glyph is the visual half of the affordance; the row is what can be
    // focused. A tooltip listening on the glyph would never hear a keyboard,
    // and one wrapped around the row describes the row instead of replacing
    // its name.
    vi.useFakeTimers();
    try {
      render();

      const dictate = requireElement(
        row("Hold to dictate"),
        "the dictation row",
      );
      act(() => {
        dictate.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      act(() => {
        vi.advanceTimersByTime(600);
      });

      const describedBy = dictate.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(
        describedBy ? document.getElementById(describedBy)?.textContent : null,
      ).toContain("release to transcribe");
    } finally {
      vi.useRealTimers();
    }
  });

  it("points the tooltip at the info glyph while keeping the row interactive", async () => {
    vi.useFakeTimers();
    try {
      render();
      const dictate = requireElement(
        row("Hold to dictate"),
        "the dictation row",
      );
      const glyph = requireElement(
        dictate.querySelector(".lucide-info")?.parentElement,
        "the info glyph",
      );
      const measureGlyph = vi.spyOn(glyph, "getBoundingClientRect");

      await act(async () => {
        dictate.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        vi.advanceTimersByTime(600);
      });

      expect(
        document.querySelector('[role="tooltip"] .MuiTooltip-arrow'),
      ).not.toBeNull();
      expect(measureGlyph).toHaveBeenCalled();
      expect(dictate.getAttribute("aria-describedby")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the local model and where it runs", () => {
    render();

    // The size belongs to the picker, where choosing a model is choosing a
    // download. This row reports the model already in use, and the parenthetical
    // is what pushed its name onto a second line at every window width.
    expect(row("AI transcription")?.textContent).toContain("Whisper Tiny");
    expect(row("AI transcription")?.textContent).not.toContain("77 MB");
    expect(row("AI transcription")?.textContent).toContain("On this computer");
  });

  it("names a long local model without its size either", () => {
    render();
    act(() => {
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            modelSize: "parakeet-ctc-0.6b",
          },
        },
      }));
    });

    expect(row("AI transcription")?.textContent).toContain(
      "NVIDIA Parakeet CTC 0.6B",
    );
    expect(row("AI transcription")?.textContent).not.toContain("613 MB");
  });

  it("calls a local model missing only once its statuses have loaded", () => {
    render();
    expect(container.textContent).not.toContain("Not downloaded yet");

    act(() => {
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            localModelManagement: {
              ...state.settings.aiTranscription.localModelManagement,
              modelStatusesLoaded: true,
            },
          },
        },
      }));
    });

    expect(row("AI transcription")?.textContent).toContain(
      "Not downloaded yet",
    );
  });

  it("does not call a downloaded but unchecked model missing", () => {
    render();
    act(() => {
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            modelSize: "base",
            localModelManagement: {
              ...state.settings.aiTranscription.localModelManagement,
              modelStatusesLoaded: true,
              modelStatuses: {
                ...state.settings.aiTranscription.localModelManagement
                  .modelStatuses,
                base: {
                  model: "base",
                  downloaded: true,
                  checked: false,
                  valid: false,
                  fileBytes: null,
                  validationError: null,
                },
              },
            },
          },
        },
      }));
    });

    expect(row("AI transcription")?.textContent).toContain("Whisper Base");
    expect(row("AI transcription")?.textContent).toContain("Not checked yet.");
    expect(row("AI transcription")?.textContent).not.toContain(
      "Not downloaded yet",
    );
  });

  it("flags a downloaded local model that failed validation as needing attention", () => {
    render();
    act(() => {
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            modelSize: "base",
            localModelManagement: {
              ...state.settings.aiTranscription.localModelManagement,
              modelStatusesLoaded: true,
              modelStatuses: {
                ...state.settings.aiTranscription.localModelManagement
                  .modelStatuses,
                base: {
                  model: "base",
                  downloaded: true,
                  checked: true,
                  valid: false,
                  fileBytes: 142_000_000,
                  validationError: "Checksum mismatch",
                },
              },
            },
          },
        },
      }));
    });

    const primary = row("AI transcription");
    expect(primary?.getAttribute("data-model-tone")).toBe("attention");
    expect(primary?.textContent).toContain("Whisper Base");
    expect(primary?.textContent).toContain("Needs attention");
    expect(primary?.textContent).not.toContain("On this computer");
    expect(primary?.textContent).not.toContain("Not downloaded yet");
    expect(primary?.textContent).not.toContain("Not checked yet.");

    act(() => {
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            localModelManagement: {
              ...state.settings.aiTranscription.localModelManagement,
              modelStatuses: {
                ...state.settings.aiTranscription.localModelManagement
                  .modelStatuses,
                base: {
                  model: "base",
                  downloaded: true,
                  checked: true,
                  valid: true,
                  fileBytes: 142_000_000,
                  validationError: null,
                },
              },
            },
          },
        },
      }));
    });

    expect(row("AI transcription")?.getAttribute("data-model-tone")).toBe(
      "active",
    );
    expect(row("AI transcription")?.textContent).toContain("Whisper Base");
    expect(row("AI transcription")?.textContent).toContain("On this computer");
    expect(row("AI transcription")?.textContent).not.toContain(
      "Needs attention",
    );
  });

  it("names the provider once one is selected, and says off when none is", () => {
    // Post-processing and the assistant default to off; off is a state the
    // card states, because an empty row would be indistinguishable from a
    // setting that failed to load.
    render();
    expect(row("AI post processing")?.textContent).toContain("Off");
    expect(row("Assistant mode")?.textContent).toContain("Off");

    act(() => {
      setAppState((state) => ({
        ...state,
        apiKeyById: {
          "key-1": {
            id: "key-1",
            name: "Groq",
            provider: "groq",
            keyFull: "gsk_test",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        settings: {
          ...state.settings,
          aiPostProcessing: { mode: "api", selectedApiKeyId: "key-1" },
          agentMode: {
            ...state.settings.agentMode,
            mode: "api",
            selectedApiKeyId: "key-1",
          },
        },
      }));
    });

    expect(row("AI post processing")?.textContent).toContain("Groq");
    expect(row("AI post processing")?.textContent).toContain("Cloud");
    expect(row("Assistant mode")?.textContent).toContain("Groq");
  });

  it("stops naming a provider the runtime would not dispatch to", () => {
    // A selected key with no credential behind it is not a configured
    // provider: the dispatch path falls back, so "Groq · Cloud" would describe
    // a request the app never makes.
    act(() => {
      setAppState((state) => ({
        ...state,
        apiKeyById: {
          "key-1": {
            id: "key-1",
            name: "Groq",
            provider: "groq",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        settings: {
          ...state.settings,
          aiPostProcessing: { mode: "api", selectedApiKeyId: "key-1" },
        },
      }));
    });

    render();

    const text = row("AI post processing")?.textContent ?? "";
    expect(text).toContain("Not configured");
    expect(text).not.toContain("Cloud");
  });

  it("shows Re-enter key for a selected migrated key that cannot be decrypted", () => {
    act(() => {
      setAppState((state) => ({
        ...state,
        apiKeyById: {
          "key-legacy": {
            id: "key-legacy",
            name: "Groq",
            provider: "groq",
            keyFull: null,
            credentialStatus: "needs_reentry",
            credentialIssue: "legacy_encryption",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        settings: {
          ...state.settings,
          aiPostProcessing: { mode: "api", selectedApiKeyId: "key-legacy" },
        },
      }));
    });

    render();

    const postRow = requireElement(
      row("AI post processing"),
      "the post-processing row",
    );
    const text = postRow.textContent ?? "";
    expect(text).toContain("Groq");
    expect(text).toContain("Re-enter key");
    expect(text).not.toContain("Cloud");
    expect(postRow.getAttribute("data-model-tone")).toBe("attention");
    expect(postRow.querySelector("svg.lucide-wand-sparkles")).not.toBeNull();
    expect(
      postRow.querySelector('[data-badge-provider="groq"]'),
    ).not.toBeNull();
    expect(
      postRow.querySelector("[data-job-glyph]")?.getAttribute("data-masked"),
    ).toBe("true");
  });

  it("reports Needs attention for invalid_format and incomplete API keys to match AI and models", () => {
    act(() => {
      setAppState((state) => ({
        ...state,
        apiKeyById: {
          "key-bad-format": {
            id: "key-bad-format",
            name: "Groq",
            provider: "groq",
            keyFull: "bad\nkey",
            credentialStatus: "invalid_format",
            credentialIssue: "invalid_key_format",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          "key-missing-region": {
            id: "key-missing-region",
            name: "Azure",
            provider: "azure",
            keyFull: "az_test",
            azureRegion: "   ",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          "key-missing-endpoint": {
            id: "key-missing-endpoint",
            name: "Local compat",
            provider: "openai-compatible",
            baseUrl: "",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            mode: "api",
            selectedApiKeyId: "key-missing-region",
          },
          aiPostProcessing: {
            mode: "api",
            selectedApiKeyId: "key-bad-format",
          },
          agentMode: {
            ...state.settings.agentMode,
            mode: "api",
            selectedApiKeyId: "key-missing-endpoint",
          },
        },
      }));
    });

    render();

    const transcription = requireElement(
      row("AI transcription"),
      "the transcription row",
    );
    expect(transcription.textContent).toContain("Azure");
    expect(transcription.textContent).toContain("Needs attention");
    expect(transcription.textContent).not.toContain("Cloud");
    expect(transcription.getAttribute("data-model-tone")).toBe("attention");
    expect(
      transcription.querySelector('[data-badge-provider="azure"]'),
    ).not.toBeNull();
    expect(
      transcription
        .querySelector('[data-badge-provider="azure"]')
        ?.getAttribute("data-badge-size"),
    ).toBe("13");

    const post = requireElement(
      row("AI post processing"),
      "the post-processing row",
    );
    expect(post.textContent).toContain("Groq");
    expect(post.textContent).toContain("Needs attention");
    expect(post.textContent).not.toContain("Cloud");
    expect(post.getAttribute("data-model-tone")).toBe("attention");
    expect(post.querySelector('[data-badge-provider="groq"]')).not.toBeNull();
    expect(
      post
        .querySelector('[data-badge-provider="groq"]')
        ?.getAttribute("data-badge-size"),
    ).toBe("12");

    // Unvendored provider stays unbadged and unmasked while still surfacing Needs attention.
    const assistant = requireElement(
      row("Assistant mode"),
      "the assistant row",
    );
    expect(assistant.textContent).toContain("OpenAI Compatible");
    expect(assistant.textContent).toContain("Needs attention");
    expect(assistant.getAttribute("data-model-tone")).toBe("attention");
    expect(assistant.querySelector("[data-badge-provider]")).toBeNull();
    expect(
      assistant.querySelector("[data-job-glyph]")?.getAttribute("data-masked"),
    ).toBe("false");
  });

  it("does not call an endpoint it cannot place Cloud", () => {
    // An endpoint provider is whatever the person configured: a server on the
    // office network is not "Cloud", and it is not "On this computer" either,
    // so the row names the provider and stops.
    act(() => {
      setAppState((state) => ({
        ...state,
        apiKeyById: {
          "key-2": {
            id: "key-2",
            name: "Home server",
            provider: "openai-compatible",
            baseUrl: "http://192.168.1.20:8000",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        settings: {
          ...state.settings,
          aiPostProcessing: { mode: "api", selectedApiKeyId: "key-2" },
        },
      }));
    });

    render();

    const text = row("AI post processing")?.textContent ?? "";
    expect(text).toContain("OpenAI Compatible");
    expect(text).not.toContain("Cloud");
    expect(text).not.toContain("On this computer");
  });

  it("links each row to the setting it reports", () => {
    render();

    click(requireElement(row("AI transcription"), "the transcription row"));
    expect(location()).toBe(
      "/dashboard/settings/ai-models#setting-ai_transcription",
    );

    click(requireElement(row("AI post processing"), "the post-processing row"));
    expect(location()).toBe(
      "/dashboard/settings/ai-models#setting-ai_post_processing",
    );

    click(requireElement(row("Assistant mode"), "the assistant mode row"));
    expect(location()).toBe(
      "/dashboard/settings/ai-models#setting-assistant_mode",
    );
  });

  it("renders three uniform peer rows in order with shared 1.9 stroke glyphs and hidden decorative icons", () => {
    render();

    const transcription = requireElement(
      row("AI transcription"),
      "the transcription button",
    );
    const postProcessing = requireElement(
      row("AI post processing"),
      "the post-processing button",
    );
    const assistant = requireElement(
      row("Assistant mode"),
      "the assistant button",
    );

    expect(
      container.querySelector('[data-model-role="supporting-group"]'),
    ).toBeNull();
    expect(transcription.parentElement).toBe(postProcessing.parentElement);
    expect(postProcessing.parentElement).toBe(assistant.parentElement);
    expect(
      Boolean(
        transcription.compareDocumentPosition(postProcessing) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(
      Boolean(
        postProcessing.compareDocumentPosition(assistant) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    expect(transcription.getAttribute("data-model-tone")).toBe("active");
    expect(postProcessing.getAttribute("data-model-tone")).toBe("inactive");
    expect(assistant.getAttribute("data-model-tone")).toBe("inactive");

    for (const button of [transcription, postProcessing, assistant]) {
      expect(button.getAttribute("type")).toBe("button");
      const badge = requireElement(
        button.querySelector("[data-job-badge]"),
        "leading job badge",
      );
      expect(badge.getAttribute("data-badge-scale")).toBe("default");
      expect(badge.querySelector("div, p")).toBeNull();
      expect(badge.parentElement?.getAttribute("aria-hidden")).toBe("true");
      // Default state is local + Off + Off, so no corner provider badges render.
      expect(badge.querySelector("[data-badge-provider]")).toBeNull();
      expect(
        badge.querySelector("[data-job-glyph]")?.getAttribute("data-masked"),
      ).toBe("false");
      const glyphSvg = requireElement(
        badge.querySelector("[data-job-glyph] svg"),
        "stock job glyph",
      );
      expect(glyphSvg.getAttribute("width")).toBe("24");
      expect(glyphSvg.getAttribute("stroke-width")).toBe("1.9");
      const chevron = requireElement(
        button.querySelector("svg.lucide-chevron-right"),
        "trailing chevron",
      );
      expect(chevron.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("reports attention and unconfigured states on transcription while keeping the stock job glyph visible", () => {
    act(() => {
      setAppState((state) => ({
        ...state,
        apiKeyById: {
          "key-legacy-stt": {
            id: "key-legacy-stt",
            name: "Deepgram",
            provider: "deepgram",
            keyFull: null,
            credentialStatus: "needs_reentry",
            credentialIssue: "legacy_encryption",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          "key-empty-stt": {
            id: "key-empty-stt",
            name: "Groq",
            provider: "groq",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          "key-unsupported-stt": {
            id: "key-unsupported-stt",
            name: "Legacy",
            provider: "unknown-provider" as ApiKeyProvider,
            keyFull: null,
            credentialStatus: "needs_reentry",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            mode: "api",
            selectedApiKeyId: "key-legacy-stt",
          },
        },
      }));
    });

    render();

    const reentryButton = requireElement(
      row("AI transcription"),
      "the transcription button",
    );
    expect(reentryButton.textContent).toContain("Deepgram");
    expect(reentryButton.textContent).toContain("Re-enter key");
    expect(reentryButton.textContent).not.toContain("Cloud");
    expect(reentryButton.getAttribute("data-model-tone")).toBe("attention");
    expect(
      reentryButton.querySelector("svg.lucide-audio-lines"),
    ).not.toBeNull();
    const reentryBadge = requireElement(
      reentryButton.querySelector('[data-badge-provider="deepgram"]'),
      "re-entry provider corner badge",
    );
    expect(reentryBadge.getAttribute("data-badge-size")).toBe("12");
    expect(reentryBadge.querySelector("svg")).not.toBeNull();
    expect(
      reentryButton
        .querySelector("[data-job-glyph]")
        ?.getAttribute("data-masked"),
    ).toBe("true");

    // When a key's provider has no display name in this context, omit the corner badge
    // so no provider mark appears without an adjacent label.
    act(() => {
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            mode: "api",
            selectedApiKeyId: "key-unsupported-stt",
          },
        },
      }));
    });

    const unsupportedButton = requireElement(
      row("AI transcription"),
      "the transcription button",
    );
    expect(unsupportedButton.textContent).toContain("Re-enter key");
    expect(unsupportedButton.querySelector("[data-badge-provider]")).toBeNull();

    act(() => {
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            mode: "api",
            selectedApiKeyId: "key-empty-stt",
          },
        },
      }));
    });

    const unconfiguredButton = requireElement(
      row("AI transcription"),
      "the transcription button",
    );
    expect(unconfiguredButton.textContent).toContain("Not configured");
    expect(unconfiguredButton.textContent).not.toContain("Cloud");
    expect(unconfiguredButton.getAttribute("data-model-tone")).toBe("inactive");
    expect(
      unconfiguredButton.querySelector("svg.lucide-audio-lines"),
    ).not.toBeNull();
    expect(
      unconfiguredButton.querySelector("[data-badge-provider]"),
    ).toBeNull();
    expect(
      unconfiguredButton
        .querySelector("[data-job-glyph]")
        ?.getAttribute("data-masked"),
    ).toBe("false");
  });

  it("reports loopback API endpoints as running on this computer with the provider corner badge", () => {
    act(() => {
      setAppState((state) => ({
        ...state,
        apiKeyById: {
          "key-ollama": {
            id: "key-ollama",
            name: "Ollama",
            provider: "ollama",
            baseUrl: "http://127.0.0.1:11434",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        settings: {
          ...state.settings,
          agentMode: {
            ...state.settings.agentMode,
            mode: "api",
            selectedApiKeyId: "key-ollama",
          },
        },
      }));
    });

    render();

    const assistant = requireElement(
      row("Assistant mode"),
      "the assistant button",
    );
    expect(assistant.textContent).toContain("Ollama");
    expect(assistant.textContent).toContain("On this computer");
    expect(assistant.textContent).not.toContain("Cloud");
    expect(assistant.getAttribute("data-model-tone")).toBe("active");
    expect(
      assistant.querySelector("svg.lucide-messages-square"),
    ).not.toBeNull();
    expect(
      assistant.querySelector('[data-badge-provider="ollama"]'),
    ).not.toBeNull();
  });

  it("keeps distinct job glyphs when all three rows share the same provider, and pairs 12px default with 13px crisp optical sizing", () => {
    act(() => {
      setAppState((state) => ({
        ...state,
        apiKeyById: {
          "key-groq": {
            id: "key-groq",
            name: "Groq",
            provider: "groq",
            keyFull: "gsk_test",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          "key-or": {
            id: "key-or",
            name: "OpenRouter",
            provider: "openrouter",
            keyFull: "sk_or_test",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          "key-openai": {
            id: "key-openai",
            name: "OpenAI",
            provider: "openai",
            keyFull: "sk_openai_test",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        settings: {
          ...state.settings,
          aiTranscription: {
            ...state.settings.aiTranscription,
            mode: "api",
            selectedApiKeyId: "key-groq",
          },
          aiPostProcessing: {
            mode: "api",
            selectedApiKeyId: "key-groq",
          },
          agentMode: {
            ...state.settings.agentMode,
            mode: "api",
            selectedApiKeyId: "key-groq",
          },
        },
      }));
    });

    render();

    // Same provider x3 still shows three distinct job glyphs.
    expect(
      row("AI transcription")?.querySelector("svg.lucide-audio-lines"),
    ).not.toBeNull();
    expect(
      row("AI post processing")?.querySelector("svg.lucide-wand-sparkles"),
    ).not.toBeNull();
    expect(
      row("Assistant mode")?.querySelector("svg.lucide-messages-square"),
    ).not.toBeNull();
    expect(
      container.querySelectorAll('[data-badge-provider="groq"]').length,
    ).toBe(3);

    // Wide and fine-stroke marks (OpenRouter, OpenAI) step up to 13px inside the 24px default glyph row.
    act(() => {
      setAppState((state) => ({
        ...state,
        settings: {
          ...state.settings,
          aiPostProcessing: {
            mode: "api",
            selectedApiKeyId: "key-or",
          },
          agentMode: {
            ...state.settings.agentMode,
            mode: "api",
            selectedApiKeyId: "key-openai",
          },
        },
      }));
    });

    expect(
      row("AI transcription")
        ?.querySelector('[data-badge-provider="groq"]')
        ?.getAttribute("data-badge-size"),
    ).toBe("12");
    expect(
      row("AI post processing")
        ?.querySelector('[data-badge-provider="openrouter"]')
        ?.getAttribute("data-badge-size"),
    ).toBe("13");
    expect(
      row("Assistant mode")
        ?.querySelector('[data-badge-provider="openai"]')
        ?.getAttribute("data-badge-size"),
    ).toBe("13");
    // All three base job glyphs stay locked at 24px for vertical alignment.
    for (const label of [
      "AI transcription",
      "AI post processing",
      "Assistant mode",
    ]) {
      expect(
        row(label)
          ?.querySelector("[data-job-glyph] svg")
          ?.getAttribute("width"),
      ).toBe("24");
    }

    // Explicit `crisp` preset enlarges every row uniformly to 26/13px.
    act(() => {
      root.render(
        createElement(
          ThemeProvider,
          { theme },
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(
              MemoryRouter,
              null,
              createElement(YourModelsCard, { badgeScale: "crisp" }),
            ),
          ),
        ),
      );
    });

    expect(
      row("AI transcription")
        ?.querySelector("[data-job-badge]")
        ?.getAttribute("data-badge-scale"),
    ).toBe("crisp");
    expect(
      row("AI transcription")
        ?.querySelector("[data-job-glyph] svg")
        ?.getAttribute("width"),
    ).toBe("26");
    expect(
      row("AI transcription")
        ?.querySelector('[data-badge-provider="groq"]')
        ?.getAttribute("data-badge-size"),
    ).toBe("13");
  });

  it("links each heading to the page that owns the whole group", () => {
    render();

    click(requireElement(link("All shortcuts"), "the shortcuts link"));
    expect(location()).toBe("/dashboard/settings/shortcuts");

    click(requireElement(link("Manage models"), "the models link"));
    expect(location()).toBe("/dashboard/settings/ai-models");
  });

  it("claims no setting anchors of its own", () => {
    render();

    // Anchors belong to the page that owns a setting, and the registry test
    // asserts each is used exactly once. The overview only points at them, so
    // an id here would be a duplicate deep-link target.
    expect(container.querySelector('[id^="setting-"]')).toBeNull();
  });
});

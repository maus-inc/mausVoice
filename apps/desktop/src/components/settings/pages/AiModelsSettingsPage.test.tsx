// @vitest-environment jsdom
import type { VoquillMigrationReport } from "@maus-inc/desktop-native-apis";
import type { ApiKey, PostProcessingMode, Tone } from "@maus-inc/types";
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

vi.mock("../../../actions/user.actions", () => ({
  setFastStyleShortDictationsEnabled: vi.fn(async () => {}),
  setStylingMode: vi.fn(async () => {}),
}));

import { ensureUiHarness } from "../../../../test/helpers/jsdom-ui-harness";
import en from "../../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../../state/app.state";
import type { AppState } from "../../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../../store";
import { theme } from "../../../theme";
import AiModelsSettingsPage from "./AiModelsSettingsPage";

ensureUiHarness();

const useAppStoreState = () => getAppState();

const makeAttentionKey = (id: string): ApiKey => ({
  id,
  name: "Migrated Groq",
  provider: "groq",
  keySuffix: "1234",
  keyFull: null,
  credentialStatus: "needs_reentry",
  credentialIssue: "legacy_encryption",
  createdAt: "2026-11-24T00:00:00Z",
});

const makeSystemTone = (id: string, name: string, sortOrder: number): Tone => ({
  id,
  name,
  promptTemplate: `${name} prompt`,
  isSystem: true,
  createdAt: 0,
  sortOrder,
});

const makeMigrationReport = (
  removedModesReset: string[],
): VoquillMigrationReport => ({
  schemaVersion: 1,
  status: "completed",
  legacyDetected: true,
  legacySourcePreserved: true,
  canRetry: false,
  detectedAt: "2026-11-24T00:00:00Z",
  completedAt: "2026-11-24T00:00:01Z",
  dismissedAt: null,
  attemptCount: 1,
  databasePhase: "migrated",
  modelsPhase: "not_found",
  audioPhase: "not_found",
  storagePhase: "not_found",
  counts: {
    hasProfile: true,
    hasPreferences: true,
    transcriptions: 0,
    dictionaryTerms: 0,
    tones: 0,
    hotkeys: 0,
    appTargets: 0,
    providerEntries: 1,
    providersNeedingAttention: 1,
    localModelsMigrated: 0,
    audioFilesMigrated: 0,
    storageFilesMigrated: 0,
  },
  removedModesReset,
  actionItems: [],
  issues: [],
});

describe("AiModelsSettingsPage", () => {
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
              null,
              createElement(AiModelsSettingsPage),
            ),
          ),
        ),
      );
    });

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders both the API key attention warning and cloud-mode reset notice together", () => {
    const key = makeAttentionKey("key-groq");
    setAppState((s) => ({
      ...s,
      apiKeyById: { [key.id]: key },
      settings: {
        ...s.settings,
        apiKeys: [key],
        apiKeysStatus: "success",
      },
      voquillMigration: {
        ...s.voquillMigration,
        status: "success",
        report: makeMigrationReport(["transcriptionMode:cloud->local"]),
      },
    }));

    render();

    expect(container.textContent).toContain(
      "1 saved API provider below needs attention before it can be used.",
    );
    expect(container.textContent).toContain(
      "Previous Voquill Cloud mode selections were reset to local or off during migration. Choose a local model or personal API provider below.",
    );
  });

  it("explains the local fallback in the off state and drops it once a provider is set", () => {
    setAppState((s) => ({
      ...s,
      toneById: {
        default: makeSystemTone("default", "Polished", 0),
        email: makeSystemTone("email", "Email", 2),
      },
      settings: {
        ...s.settings,
        aiPostProcessing: { ...s.settings.aiPostProcessing, mode: "none" },
      },
    }));

    render();

    // The off row itself says that styling still happens; the row no longer
    // shows a separate LocalStylingNotice card below it.
    expect(container.textContent).not.toContain("AI post-processing is off");
    expect(container.textContent).not.toContain(
      "Built-in styles still run on this device, with no network call.",
    );
    expect(container.textContent).not.toContain("Polished and Email");
    // The switch decides whether a short dictation skips the provider call. In
    // the off state there is no provider call, so offering it would present the
    // same choice twice and imply the local styling could be turned off here.
    expect(container.textContent).not.toContain(
      "Fast styling for short dictations",
    );

    act(() => {
      setAppState((s) => ({
        ...s,
        settings: {
          ...s.settings,
          aiPostProcessing: { ...s.settings.aiPostProcessing, mode: "api" },
        },
      }));
    });

    expect(container.textContent).not.toContain("AI post-processing is off");
    expect(container.textContent).toContain(
      "Fast styling for short dictations",
    );
  });

  const makeKey = (
    overrides: Partial<ApiKey> & Pick<ApiKey, "id">,
  ): ApiKey => ({
    name: "Saved provider",
    provider: "openai",
    keySuffix: "1234",
    keyFull: "placeholder-key-value",
    credentialStatus: "usable",
    credentialIssue: null,
    createdAt: "2026-11-24T00:00:00Z",
    ...overrides,
  });

  /** The rendered row for one setting, found by its anchor id. */
  const rowOf = (settingKey: string): HTMLElement => {
    const row = container.querySelector<HTMLElement>(`#setting-${settingKey}`);
    if (!row) {
      throw new Error(`row ${settingKey} is not rendered`);
    }
    return row;
  };

  const setKeys = (
    keys: ApiKey[],
    status: "success" | "loading" | "idle" | "error" = "success",
  ) => {
    act(() => {
      setAppState((s) => ({
        ...s,
        apiKeyById: Object.fromEntries(keys.map((key) => [key.id, key])),
        settings: { ...s.settings, apiKeys: keys, apiKeysStatus: status },
      }));
    });
  };

  const setTranscription = (
    mode: "api" | "local" | null,
    selectedApiKeyId: string | null,
  ) => {
    act(() => {
      setAppState((s) => ({
        ...s,
        settings: {
          ...s.settings,
          aiTranscription: {
            ...s.settings.aiTranscription,
            mode,
            selectedApiKeyId,
          },
        },
      }));
    });
  };

  const setPostProcessing = (
    mode: PostProcessingMode | null,
    selectedApiKeyId: string | null,
    postProcessingModel: string | null = null,
  ) => {
    act(() => {
      setAppState((s) => {
        const next: AppState = {
          ...s,
          settings: {
            ...s.settings,
            aiPostProcessing: {
              ...s.settings.aiPostProcessing,
              mode,
              selectedApiKeyId,
            },
          },
        };
        if (mode === "api" && selectedApiKeyId) {
          next.apiKeyById = {
            ...s.apiKeyById,
            [selectedApiKeyId]: {
              ...s.apiKeyById[selectedApiKeyId],
              postProcessingModel,
            },
          };
        }
        return next;
      });
    });
  };

  it("reports the provider selected for transcription, not a fixed one", () => {
    setKeys([
      makeKey({
        id: "key-deepgram",
        name: "Personal Deepgram",
        provider: "deepgram",
      }),
      makeKey({ id: "key-openai", name: "Work OpenAI", provider: "openai" }),
    ]);
    setTranscription("api", "key-deepgram");
    render();

    expect(rowOf("ai_transcription").textContent).toContain("Deepgram");
    expect(rowOf("ai_transcription").textContent).toContain(
      "Personal Deepgram",
    );

    act(() => setTranscription("api", "key-openai"));

    expect(rowOf("ai_transcription").textContent).toContain("OpenAI");
    expect(rowOf("ai_transcription").textContent).toContain("Work OpenAI");
    expect(rowOf("ai_transcription").textContent).not.toContain("Deepgram");
  });

  it("reports the provider selected for post processing, and Off when it is switched off", () => {
    setKeys([
      makeKey({ id: "key-gemini", name: "Gemini team", provider: "gemini" }),
      makeKey({ id: "key-groq", name: "Personal Groq", provider: "groq" }),
    ]);
    setPostProcessing("api", "key-gemini", "gemini-2.5-flash");
    render();

    expect(rowOf("ai_post_processing").textContent).toContain("Gemini");
    expect(rowOf("ai_post_processing").textContent).toContain("Gemini team");

    act(() => setPostProcessing("none", "key-gemini"));

    const off = rowOf("ai_post_processing");
    expect(off.textContent).toContain("Off");
    // A switched-off task does not suggest a provider is still doing the work,
    // and it says what happens instead.
    expect(off.textContent).not.toContain("Gemini");
    expect(off.textContent).toContain("Built-in styles still run");

    act(() => setPostProcessing("api", "key-groq"));

    expect(rowOf("ai_post_processing").textContent).toContain("Groq");
  });

  it("reports Local post processing as running on this computer, and the provider again when switched back", () => {
    // The reported defect: Local left the row naming the provider the switch
    // had moved away from, because the resolver had no Local case and fell
    // through to the credential checks. Every switch re-answers from the store
    // without a reload, so the row follows the segmented control both ways.
    setKeys([
      makeKey({ id: "key-groq", name: "Personal Groq", provider: "groq" }),
    ]);
    setPostProcessing("api", "key-groq");
    render();

    expect(rowOf("ai_post_processing").textContent).toContain("Groq");

    act(() => setPostProcessing("local", "key-groq"));

    const local = rowOf("ai_post_processing");
    expect(local.textContent).toContain("On this computer");
    expect(local.textContent).toContain(
      "runs on this computer, with no API key",
    );
    expect(local.textContent).not.toContain("Groq");

    act(() => setPostProcessing("api", "key-groq"));

    expect(rowOf("ai_post_processing").textContent).toContain("Groq");
  });

  it("reports local transcription as running on this computer, with no key", () => {
    setKeys([makeKey({ id: "key-deepgram", provider: "deepgram" })]);
    setTranscription("local", "key-deepgram");
    render();

    const row = rowOf("ai_transcription");
    expect(row.textContent).toContain("On this computer");
    expect(row.textContent).toContain("runs on this computer, with no API key");
    expect(row.textContent).not.toContain("Deepgram");
  });

  it("says nothing about a credential until the key list loads", () => {
    setKeys([], "loading");
    setTranscription("api", "key-pending-load");
    setPostProcessing("api", "key-pending-load");
    render();

    // Neither row can judge a selection it has not read, so neither claims one.
    expect(rowOf("ai_transcription").textContent).toContain("AI transcription");
    expect(rowOf("ai_transcription").textContent).not.toContain(
      "Not configured",
    );
    expect(rowOf("ai_transcription").textContent).not.toContain(
      "Needs attention",
    );
    expect(rowOf("ai_post_processing").textContent).not.toContain(
      "Not configured",
    );

    setKeys([], "success");
    render();

    // With the selection retained but no record for it, the row reports
    // missing-key rather than not-configured.
    expect(rowOf("ai_transcription").textContent).toContain("Missing key");
    expect(rowOf("ai_post_processing").textContent).toContain("Missing key");

    // Clearing the selection leaves nothing chosen, so the row reports
    // not-configured.
    setTranscription("api", null);
    setPostProcessing("api", null);
    render();

    expect(rowOf("ai_transcription").textContent).toContain("Not configured");
    expect(rowOf("ai_post_processing").textContent).toContain("Not configured");
  });

  it("reports a selected key that no longer exists as missing rather than configured", () => {
    setKeys([makeKey({ id: "key-other", provider: "openai" })]);
    setTranscription("api", "key-deleted-in-another-window");
    render();

    const row = rowOf("ai_transcription");
    expect(row.textContent).toContain("Missing key");
    expect(row.textContent).toContain("no longer exists");
  });

  it("reports a provider this build cannot read instead of a blank row", () => {
    setKeys([
      makeKey({
        id: "key-future",
        provider: "a-provider-from-a-newer-build" as ApiKey["provider"],
      }),
    ]);
    setTranscription("api", "key-future");
    render();

    const row = rowOf("ai_transcription");
    expect(row.textContent).toContain("Unsupported provider");
    expect(row.textContent).toContain("does not know");
  });

  it("separates an unreadable key from an incomplete one", () => {
    setKeys([
      makeKey({
        id: "key-locked",
        provider: "groq",
        keyFull: null,
        credentialStatus: "needs_reentry",
        credentialIssue: "decryption_failed",
      }),
      makeKey({
        id: "key-incomplete",
        provider: "openai-compatible",
        keyFull: "",
        baseUrl: "",
        credentialStatus: "invalid_format",
        credentialIssue: "missing_endpoint",
      }),
    ]);
    setPostProcessing("api", "key-locked");
    render();

    expect(rowOf("ai_post_processing").textContent).toContain("Re-enter key");

    act(() => setPostProcessing("api", "key-incomplete"));

    expect(rowOf("ai_post_processing").textContent).toContain(
      "Needs attention",
    );
  });

  it("opens each task's own configuration dialog, never a provider key form", () => {
    setKeys([
      makeKey({ id: "key-groq", provider: "groq" }),
      makeKey({ id: "key-openai", provider: "openai" }),
    ]);
    setTranscription("api", "key-openai");
    setPostProcessing("api", "key-groq");
    render();

    act(() => rowOf("ai_transcription").click());
    expect(useAppStoreState().settings.aiTranscriptionDialogOpen).toBe(true);
    expect(useAppStoreState().settings.aiPostProcessingDialogOpen).toBe(false);

    act(() =>
      produceAppState((draft) => {
        draft.settings.aiTranscriptionDialogOpen = false;
      }),
    );
    act(() => rowOf("ai_post_processing").click());
    expect(useAppStoreState().settings.aiPostProcessingDialogOpen).toBe(true);
  });

  it("reports every transcription and post-processing pairing the issue describes", () => {
    const keys = [
      makeKey({ id: "dg", name: "Personal Deepgram", provider: "deepgram" }),
      makeKey({ id: "gr", name: "Personal Groq", provider: "groq" }),
      makeKey({ id: "oa", name: "Work OpenAI", provider: "openai" }),
      makeKey({ id: "ge", name: "Team Gemini", provider: "gemini" }),
    ];
    setKeys(keys);
    render();

    const cases = [
      {
        transcription: ["api", "dg"] as const,
        postProcessing: ["api", "gr", "qwen-2.5-coder"] as const,
        speech: ["Deepgram", "Personal Deepgram"],
        cleanup: ["Groq", "Personal Groq"],
      },
      {
        transcription: ["api", "oa"] as const,
        postProcessing: ["api", "oa", "gpt-4o"] as const,
        speech: ["OpenAI", "Work OpenAI"],
        cleanup: ["OpenAI", "Work OpenAI"],
      },
      {
        transcription: ["api", "gr"] as const,
        postProcessing: ["api", "ge", "gemini-2.5-flash"] as const,
        speech: ["Groq", "Personal Groq"],
        cleanup: ["Gemini", "Team Gemini"],
      },
      {
        transcription: ["local", "gr"] as const,
        postProcessing: ["api", "gr", "qwen-2.5-coder"] as const,
        speech: ["On this computer"],
        cleanup: ["Groq", "Personal Groq"],
      },
      {
        transcription: ["api", "dg"] as const,
        postProcessing: ["none", "gr"] as const,
        speech: ["Deepgram", "Personal Deepgram"],
        cleanup: ["Off"],
      },
    ];

    for (const entry of cases) {
      const [transcriptionMode, transcriptionKey] = entry.transcription;
      const [postProcessingMode, postProcessingKey, postProcessingModel] =
        entry.postProcessing;
      act(() => {
        setTranscription(transcriptionMode, transcriptionKey);
        setPostProcessing(
          postProcessingMode,
          postProcessingKey,
          postProcessingModel ?? null,
        );
      });

      const speech = rowOf("ai_transcription").textContent ?? "";
      const cleanup = rowOf("ai_post_processing").textContent ?? "";
      for (const fragment of entry.speech) {
        expect(speech, `${entry.transcription} speech`).toContain(fragment);
      }
      for (const fragment of entry.cleanup) {
        expect(cleanup, `${entry.postProcessing} cleanup`).toContain(fragment);
      }
    }
  });

  it("does not claim a task is configured when the provider cannot do that task", () => {
    // Claude is a real, usable key for post processing and cannot transcribe.
    // `getTranscriptionPrefs` refuses it and falls back to the local model, so
    // the row must say so rather than show the same "Configured" it shows for
    // a provider that really will run the dictation.
    setKeys([
      makeKey({ id: "key-claude", name: "Work Claude", provider: "claude" }),
    ]);
    setTranscription("api", "key-claude");
    render();

    const transcription = rowOf("ai_transcription");
    expect(transcription.textContent).toContain("Claude");
    expect(transcription.textContent).toContain("cannot do this task");
    expect(transcription.textContent).not.toContain("Configured");
    expect(transcription.textContent).toContain("Cannot do this task");

    // The same key is the correct choice for the other task, which is what
    // makes this a per-task judgement rather than a verdict on the provider.
    act(() => setPostProcessing("api", "key-claude", "claude-3-opus"));

    const postProcessing = rowOf("ai_post_processing");
    expect(postProcessing.textContent).toContain("Claude");
    expect(postProcessing.textContent).toContain("Configured");
  });

  it("reports a transcription-only provider as usable for speech and not for cleanup", () => {
    // Deepgram transcribes and does not generate text, so the pairing with
    // post processing is the reverse of the Claude case above.
    setKeys([
      makeKey({
        id: "key-deepgram",
        name: "Personal Deepgram",
        provider: "deepgram",
      }),
    ]);
    setTranscription("api", "key-deepgram");
    setPostProcessing("api", "key-deepgram");
    render();

    expect(rowOf("ai_transcription").textContent).toContain("Deepgram");
    expect(rowOf("ai_transcription").textContent).toContain("Configured");

    const postProcessing = rowOf("ai_post_processing");
    expect(postProcessing.textContent).toContain("Deepgram");
    expect(postProcessing.textContent).toContain("cannot do this task");
  });

  it("renders a key written by a newer build instead of taking the page down", () => {
    // `getProviderRepo` has no case for a provider string this build does not
    // ship, so the capability predicate is one `undefined` away from throwing
    // during render. A downgrade, or a record written by a newer version, is
    // exactly the input the unknown-provider state exists for, so the row has
    // to survive it rather than blank the page.
    setKeys([
      makeKey({
        id: "key-future",
        provider: "a-provider-from-a-newer-build" as ApiKey["provider"],
      }),
    ]);
    setTranscription("api", "key-future");
    setPostProcessing("api", "key-future");
    render();

    expect(rowOf("ai_transcription").textContent).toContain(
      "Unsupported provider",
    );
    expect(rowOf("ai_post_processing").textContent).toContain(
      "Unsupported provider",
    );
  });

  it("still reports local and off when the key list fails to load", () => {
    // The failure mode CodeAnt found: with the key list in `error`, a local
    // transcription and a switched-off post processing both went blank, and
    // stayed blank, even though neither answer needs a key. On the page this is
    // the difference between "running on this computer" and an empty row.
    setKeys([], "error");
    setTranscription("local", null);
    setPostProcessing("none", null);
    render();

    const transcription = rowOf("ai_transcription");
    expect(transcription.textContent).toContain("On this computer");
    expect(transcription.textContent).toContain(
      "runs on this computer, with no API key",
    );

    const postProcessing = rowOf("ai_post_processing");
    expect(postProcessing.textContent).toContain("Off");
    expect(postProcessing.textContent).toContain("Built-in styles still run");
  });

  it("names an explicitly chosen key even when a personal default exists", () => {
    // The personal-default rules may only fill in a selection the person has
    // not made. A key someone picked themselves is what the row reports.
    setKeys([
      makeKey({
        id: "personal-deepgram",
        name: "Personal Deepgram",
        provider: "deepgram",
      }),
      makeKey({
        id: "chosen",
        name: "Studio ElevenLabs",
        provider: "elevenlabs",
      }),
    ]);
    setTranscription("api", "chosen");
    render();

    const row = rowOf("ai_transcription");
    expect(row.textContent).toContain("ElevenLabs");
    expect(row.textContent).toContain("Studio ElevenLabs");
    expect(row.textContent).not.toContain("Deepgram");
  });

  it("reports Model needed for Ollama with no post-processing model", () => {
    setKeys([makeKey({ id: "key-ollama", provider: "ollama" })]);
    setPostProcessing("api", "key-ollama", null);
    render();

    const row = rowOf("ai_post_processing");
    expect(row.textContent).toContain("Ollama");
    expect(row.textContent).toContain("Model needed");
  });

  it("reports Configured for Ollama with a post-processing model", () => {
    setKeys([makeKey({ id: "key-ollama", provider: "ollama" })]);
    setPostProcessing("api", "key-ollama", "llama3.2");
    render();

    const row = rowOf("ai_post_processing");
    expect(row.textContent).toContain("Ollama");
    expect(row.textContent).toContain("Configured");
  });

  it("reports Model needed for OpenAI-compatible with no post-processing model", () => {
    setKeys([makeKey({ id: "key-oai-compat", provider: "openai-compatible" })]);
    setPostProcessing("api", "key-oai-compat", null);
    render();

    const row = rowOf("ai_post_processing");
    expect(row.textContent).toContain("OpenAI Compatible");
    expect(row.textContent).toContain("Model needed");
  });

  it("reports Configured for OpenAI-compatible with a post-processing model", () => {
    setKeys([makeKey({ id: "key-oai-compat", provider: "openai-compatible" })]);
    setPostProcessing("api", "key-oai-compat", "gpt-4o-mini");
    render();

    const row = rowOf("ai_post_processing");
    expect(row.textContent).toContain("OpenAI Compatible");
    expect(row.textContent).toContain("Configured");
  });

  it("does not report Model needed for a default-capable provider with no model", () => {
    // OpenAI has a default model, so a null postProcessingModel must not
    // produce a false "Model needed" while cleanup actually runs.
    setKeys([makeKey({ id: "key-openai", provider: "openai" })]);
    setPostProcessing("api", "key-openai", null);
    render();

    const row = rowOf("ai_post_processing");
    expect(row.textContent).toContain("OpenAI");
    expect(row.textContent).toContain("Configured");
    expect(row.textContent).not.toContain("Model needed");
  });

  it("leaves dialog lifecycle to the root, so closing one cannot repaint a row", () => {
    // The flash this fixes: the page used to mount its own credential dialog
    // with `provider={keyDialog ?? "groq"}`, so the moment the dialog closed
    // its provider fell back to Groq and the exit transition painted a Groq
    // dialog over the page. The page now opens the root's task dialogs and
    // renders none itself, so there is no page-owned exit transition left to
    // paint. Asserting on the page's own markup rather than on a frame timing
    // keeps the guarantee structural.
    setKeys([
      makeKey({ id: "dg", name: "Personal Deepgram", provider: "deepgram" }),
      makeKey({ id: "gr", name: "Personal Groq", provider: "groq" }),
    ]);
    setTranscription("api", "dg");
    setPostProcessing("api", "gr");
    render();

    const before = rowOf("ai_transcription").outerHTML;

    act(() => rowOf("ai_transcription").click());
    expect(document.querySelector(".MuiDialog-root")).toBeNull();
    act(() =>
      produceAppState((draft) => {
        draft.settings.aiTranscriptionDialogOpen = false;
      }),
    );

    expect(document.querySelector(".MuiDialog-root")).toBeNull();
    expect(rowOf("ai_transcription").outerHTML).toBe(before);
    // No second, page-local key form survives to flash in as the dialog exits.
    expect(container.textContent).not.toContain("Current key ends with");
  });

  it("stays synchronized when a dialog switches the provider while the page is mounted", () => {
    setKeys([
      makeKey({
        id: "key-deepgram",
        name: "Personal Deepgram",
        provider: "deepgram",
      }),
      makeKey({
        id: "key-eleven",
        name: "ElevenLabs live",
        provider: "elevenlabs",
      }),
    ]);
    setTranscription("api", "key-deepgram");
    render();

    expect(container.textContent).toContain("Personal Deepgram");

    // What the dialog writes is the same store state the row reads.
    act(() => setTranscription("api", "key-eleven"));

    expect(container.textContent).toContain("ElevenLabs");
    expect(container.textContent).toContain("ElevenLabs live");
    expect(container.textContent).not.toContain("Deepgram");
  });

  it("saves provider and credential changes through the dialog", () => {
    setKeys([
      makeKey({
        id: "key-deepgram-1",
        name: "First Deepgram",
        provider: "deepgram",
      }),
      makeKey({
        id: "key-deepgram-2",
        name: "Second Deepgram",
        provider: "deepgram",
      }),
    ]);
    setTranscription("api", "key-deepgram-1");
    render();

    expect(rowOf("ai_transcription").textContent).toContain("First Deepgram");

    // Opening the dialog reads the same store state the row displays.
    act(() => rowOf("ai_transcription").click());
    expect(useAppStoreState().settings.aiTranscriptionDialogOpen).toBe(true);

    // The dialog saves a different key for the same provider.
    act(() => setTranscription("api", "key-deepgram-2"));

    // Closing the dialog does not revert the choice.
    act(() =>
      produceAppState((draft) => {
        draft.settings.aiTranscriptionDialogOpen = false;
      }),
    );

    expect(rowOf("ai_transcription").textContent).toContain("Second Deepgram");
    expect(rowOf("ai_transcription").textContent).not.toContain(
      "First Deepgram",
    );

    // Reopening Settings keeps the saved choice.
    act(() => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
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
              createElement(AiModelsSettingsPage),
            ),
          ),
        ),
      );
    });

    expect(rowOf("ai_transcription").textContent).toContain("Second Deepgram");
  });
});

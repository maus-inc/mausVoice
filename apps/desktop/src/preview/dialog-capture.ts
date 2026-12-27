import type { OpenRouterModel } from "@maus-inc/types";
import type { SettingsApiKey } from "../state/settings.state";
import { openAssistantModeDialog } from "../actions/assistant-mode.actions";
import { produceAppState } from "../store";
import { getMyEffectiveUserId } from "../utils/user.utils";

const OPENROUTER_PREVIEW_MODELS: OpenRouterModel[] = [
  {
    id: "openai/gpt-4o-mini",
    name: "OpenAI: GPT-4o mini",
    context_length: 128000,
    pricing: { prompt: "0.00000015", completion: "0.0000006" },
  },
  {
    id: "anthropic/claude-3.5-haiku",
    name: "Anthropic: Claude 3.5 Haiku",
    context_length: 200000,
    pricing: { prompt: "0.0000008", completion: "0.000004" },
  },
];

type PreviewDraft = Parameters<Parameters<typeof produceAppState>[0]>[0];

const upsertPreviewApiKey = (draft: PreviewDraft, apiKey: SettingsApiKey) => {
  if (draft.settings.apiKeys.some((key) => key.id === apiKey.id)) return;
  draft.settings.apiKeys = [...draft.settings.apiKeys, apiKey];
  draft.apiKeyById[apiKey.id] = apiKey;
};

const seedAppStyling = () => {
  produceAppState((draft) => {
    const user = draft.userById[getMyEffectiveUserId(draft)];
    if (user) user.stylingMode = "app";
    draft.tones.status = "success";
    draft.tones.appTargetsStatus = "success";
  });
};

const seedProviderPickers = () => {
  produceAppState((draft) => {
    const apiKey = {
      id: "preview-openrouter-key",
      name: "OpenRouter preview key",
      provider: "openrouter" as const,
      createdAt: "2026-08-14T09:00:00.000Z",
      keySuffix: "…preview",
      keyFull: "preview",
      credentialStatus: "usable" as const,
      postProcessingModel: "openai/gpt-4o-mini",
    };
    upsertPreviewApiKey(draft, apiKey);
    draft.settings.aiPostProcessing.mode = "api";
    draft.settings.aiPostProcessing.selectedApiKeyId = apiKey.id;
    draft.settings.openRouterModels = OPENROUTER_PREVIEW_MODELS;
    draft.settings.openRouterModelsStatus = "success";
  });
};

const seedLocalStyleProfiles = () => {
  seedProviderPickers();
  produceAppState((draft) => {
    draft.settings.aiPostProcessing.mode = "local";
    draft.settings.aiPostProcessingDialogOpen = true;
    draft.settings.localStyleProfiles = {
      builtIn: {},
      custom: [
        {
          id: "preview-profile",
          name: "Standup notes",
          baseToneId: "default",
          overrides: { format: "notes" as const },
        },
      ],
    };
  });
};

const seedLoopbackPicker = (provider: "ollama" | "openai-compatible") => {
  produceAppState((draft) => {
    const stale = draft.settings.apiKeys.filter(
      (key) => key.credentialStatus !== "usable",
    );
    for (const key of stale) delete draft.apiKeyById[key.id];
    draft.settings.apiKeys = draft.settings.apiKeys.filter(
      (key) => key.credentialStatus === "usable",
    );
    const apiKey = {
      id: `preview-${provider}-key`,
      name: `${provider} preview key`,
      provider,
      createdAt: "2026-08-14T09:00:00.000Z",
      keySuffix: "…preview",
      keyFull: "preview",
      credentialStatus: "usable" as const,
      baseUrl:
        provider === "ollama"
          ? "http://127.0.0.1:11434"
          : "http://127.0.0.1:8080/v1",
      includeV1Path: provider === "openai-compatible",
      postProcessingModel: null,
    };
    upsertPreviewApiKey(draft, apiKey);
    draft.settings.aiPostProcessing.mode = "api";
    draft.settings.aiPostProcessing.selectedApiKeyId = apiKey.id;
  });
};

const openers: Record<string, () => void> = {
  shortcuts: () => {
    produceAppState((draft) => {
      draft.settings.shortcutsDialogOpen = true;
    });
  },
  "style-hotkeys": () => {
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = true;
    });
  },
  "agent-mode": () => {
    openAssistantModeDialog();
  },
  "dictation-language": () => {
    produceAppState((draft) => {
      draft.settings.dictationLanguageDialogOpen = true;
    });
  },
  "change-password": () => {
    produceAppState((draft) => {
      draft.settings.changePasswordDialogOpen = true;
    });
  },
  "app-keybindings": () => {
    produceAppState((draft) => {
      draft.settings.appKeybindingsDialogOpen = true;
    });
  },
  "restore-backup": () => {
    produceAppState((draft) => {
      draft.settings.restoreBackupDialogOpen = true;
    });
  },
  "tone-create": () => {
    produceAppState((draft) => {
      draft.toneEditor = {
        open: true,
        mode: "create",
        toneId: null,
        targetId: null,
      };
    });
  },
  "elevation-declined": () => {
    produceAppState((draft) => {
      draft.settings.elevationDeclinedDialogOpen = true;
    });
  },
  retranscribe: () => {
    produceAppState((draft) => {
      draft.transcriptions.retranscribeDialogOpen = true;
      draft.transcriptions.retranscribeDialogTranscriptionId =
        draft.transcriptions.transcriptionIds[0] ?? null;
    });
  },
  "tone-editor-custom": () => {
    produceAppState((draft) => {
      const toneId =
        Object.values(draft.toneById).find((tone) => !tone.isSystem)?.id ??
        Object.keys(draft.toneById)[0] ??
        null;
      draft.toneEditor = {
        open: true,
        mode: "edit",
        toneId,
        targetId: null,
      };
    });
  },
  "tone-editor": () => {
    produceAppState((draft) => {
      const toneId = Object.keys(draft.toneById)[0] ?? null;
      draft.toneEditor = {
        open: true,
        mode: toneId ? "edit" : "create",
        toneId,
        targetId: null,
      };
    });
  },
  "feature-release": () => {
    produceAppState((draft) => {
      draft.local.featureSeenAt = null;
      for (const user of Object.values(draft.userById)) {
        if (user) user.createdAt = "2020-01-01T00:00:00.000Z";
      }
    });
  },
  update: () => {
    produceAppState((draft) => {
      draft.updater.dialogOpen = true;
    });
  },
  "multi-device": () => {
    produceAppState((draft) => {
      draft.settings.multiDeviceDialogOpen = true;
    });
  },
  "ollama-model-picker": () => seedLoopbackPicker("ollama"),
  "openai-compatible-picker": () => seedLoopbackPicker("openai-compatible"),
  "ai-post-processing-local": seedLocalStyleProfiles,
  "styling-app": seedAppStyling,
  "styling-manual": () => {
    seedProviderPickers();
    produceAppState((draft) => {
      const manualId = Object.values(draft.toneById).find(
        (tone) => !tone.isSystem,
      )?.id;
      const user = draft.userById[getMyEffectiveUserId(draft)];
      if (user) {
        user.stylingMode = "manual";
        if (manualId) {
          user.activeToneIds = Array.from(
            new Set([manualId, ...(user.activeToneIds ?? [])]),
          );
          user.selectedToneId = manualId;
        }
      }
    });
  },
  "styling-view-tone": () => {
    produceAppState((draft) => {
      draft.tones.viewingToneId =
        Object.values(draft.toneById).find((tone) => !tone.isSystem)?.id ??
        null;
      draft.tones.viewingToneOpen = true;
    });
  },
  "voice-typing-tip": () => {
    produceAppState((draft) => {
      const now = Date.now();
      draft.voiceTypingTipPrompt = {
        id: 1,
        variantIndex: 0,
        ctaKind: "try",
        shortcutCombo: null,
        shownAtMs: now,
        noThanksRevealAtMs: now + 10_000,
        noThanksVisible: true,
        mirroredOnPill: false,
      };
    });
  },
  "onboarding-tutorial": () => {
    produceAppState((draft) => {
      draft.onboarding.currentPage = "tutorial";
    });
  },
  "elevenlabs-keyterms": () => {
    produceAppState((draft) => {
      const apiKey = {
        id: "preview-elevenlabs-key",
        name: "ElevenLabs preview key",
        provider: "elevenlabs" as const,
        createdAt: "2026-08-14T09:00:00.000Z",
        keySuffix: "…preview",
        keyFull: "preview",
        credentialStatus: "usable" as const,
        transcriptionModel: "scribe_v1",
      };
      if (!draft.settings.apiKeys.some((key) => key.id === apiKey.id)) {
        draft.settings.apiKeys = [...draft.settings.apiKeys, apiKey];
        draft.apiKeyById[apiKey.id] = apiKey;
      }
      draft.settings.aiTranscription.mode = "api";
      draft.settings.aiTranscription.selectedApiKeyId = apiKey.id;
      draft.settings.apiKeysStatus = "success";
    });
  },
  "openrouter-picker": () => {
    seedProviderPickers();
    produceAppState((draft) => {
      draft.settings.aiPostProcessingDialogOpen = true;
    });
  },
};

export const applyPreviewDialog = (search: string): void => {
  const id = new URLSearchParams(search).get("previewDialog");
  if (!id) return;
  const open = openers[id];
  if (!open) return;
  open();
  // The routed scenario can reset the store after first paint, so re-apply once
  // the route has settled.
  window.setTimeout(open, 800);
};

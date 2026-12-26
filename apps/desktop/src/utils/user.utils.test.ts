import type {
  Hotkey,
  Transcription,
  User,
  UserPreferences,
} from "@maus-inc/types";
import { describe, expect, it, vi } from "vitest";
import { AppState, INITIAL_APP_STATE } from "../state/app.state";
import { KEYBOARD_LAYOUT_LANGUAGE } from "./language.utils";
import {
  API_KEY_WARNING_CODES,
  getActiveDictationLanguage,
  getConfiguredDictationLanguageCodes,
  getDictationSpeed,
  getGenerativePrefs,
  getMyDictationLanguage,
  getMyProfileImage,
  getTranscriptionPrefs,
  loadMyEffectiveDictationLanguage,
  LOCAL_USER_ID,
  setUserPreferences,
} from "./user.utils";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: invokeMock,
}));

const additionalLanguageHotkey = (language: string): Hotkey => ({
  id: `hotkey-${language}`,
  actionName: `additional-language:${language}`,
  keys: ["KeyZ"],
});

const makeState = (args: {
  primaryLanguage?: string | null;
  activeDictationLanguage?: string | null;
  additionalLanguages?: string[];
  override?: string | null;
}): AppState => {
  const hotkeyById: Record<string, Hotkey> = {};
  for (const language of args.additionalLanguages ?? []) {
    const hotkey = additionalLanguageHotkey(language);
    hotkeyById[hotkey.id] = hotkey;
  }

  return {
    ...INITIAL_APP_STATE,
    dictationLanguageOverride: args.override ?? null,
    userById: {
      [LOCAL_USER_ID]: {
        preferredLanguage: args.primaryLanguage ?? null,
      } as User,
    },
    userPrefs:
      args.activeDictationLanguage === undefined
        ? null
        : ({
            activeDictationLanguage: args.activeDictationLanguage,
          } as UserPreferences),
    hotkeyById,
  };
};

it("treats a missing persisted profile image map as no image", () => {
  const state = makeState({});
  state.local = { ...state.local, profileImageByUserId: undefined as never };
  expect(getMyProfileImage(state)).toBeNull();
});

describe("getConfiguredDictationLanguageCodes", () => {
  it("always includes auto", () => {
    const codes = getConfiguredDictationLanguageCodes(makeState({}));
    expect(codes.has("auto")).toBe(true);
  });

  it("includes additional configured languages", () => {
    const codes = getConfiguredDictationLanguageCodes(
      makeState({ additionalLanguages: ["es", "fr"] }),
    );
    expect(codes.has("es")).toBe(true);
    expect(codes.has("fr")).toBe(true);
  });

  it("does not include the primary concrete code", () => {
    const codes = getConfiguredDictationLanguageCodes(
      makeState({ primaryLanguage: "en" }),
    );
    expect(codes.has("en")).toBe(false);
  });
});

describe("getActiveDictationLanguage", () => {
  it("returns the sentinel when unset", () => {
    expect(getActiveDictationLanguage(makeState({}))).toBe("primary");
  });

  it("returns the sentinel when explicitly set to primary", () => {
    expect(
      getActiveDictationLanguage(
        makeState({ activeDictationLanguage: "primary" }),
      ),
    ).toBe("primary");
  });

  it("honors a configured concrete code", () => {
    expect(
      getActiveDictationLanguage(
        makeState({
          activeDictationLanguage: "es",
          additionalLanguages: ["es"],
        }),
      ),
    ).toBe("es");
  });

  it("falls through to the sentinel for a stale value not in the configured set", () => {
    expect(
      getActiveDictationLanguage(
        makeState({ activeDictationLanguage: "secondary" }),
      ),
    ).toBe("primary");
  });

  it("falls through to the sentinel when the active language was removed from the set", () => {
    expect(
      getActiveDictationLanguage(
        makeState({
          activeDictationLanguage: "es",
          additionalLanguages: ["fr"],
        }),
      ),
    ).toBe("primary");
  });

  it("honors auto since it is always configured", () => {
    expect(
      getActiveDictationLanguage(
        makeState({ activeDictationLanguage: "auto" }),
      ),
    ).toBe("auto");
  });
});

describe("loadMyEffectiveDictationLanguage", () => {
  it("reads the keyboard language when the preference names it", async () => {
    invokeMock.mockResolvedValue("de-DE");
    const state = makeState({ primaryLanguage: KEYBOARD_LAYOUT_LANGUAGE });

    await expect(loadMyEffectiveDictationLanguage(state)).resolves.toBe("de");
  });

  it("falls back to English when the keyboard cannot be read", async () => {
    invokeMock.mockRejectedValue(new Error("no keyboard"));
    const state = makeState({ primaryLanguage: KEYBOARD_LAYOUT_LANGUAGE });

    await expect(loadMyEffectiveDictationLanguage(state)).resolves.toBe("en");
  });

  it("falls back to auto-detect when the layout is not a language", async () => {
    invokeMock.mockResolvedValue("xkb:us:intl:eng");
    const state = makeState({ primaryLanguage: KEYBOARD_LAYOUT_LANGUAGE });

    await expect(loadMyEffectiveDictationLanguage(state)).resolves.toBe("auto");
  });
});

describe("getMyDictationLanguage", () => {
  it("lets a transient override take precedence over the active language", () => {
    const state = makeState({
      primaryLanguage: "en",
      activeDictationLanguage: "es",
      additionalLanguages: ["es"],
      override: "fr",
    });
    expect(getMyDictationLanguage(state)).toBe("fr");
  });

  it("uses the active language over the primary", () => {
    const state = makeState({
      primaryLanguage: "en",
      activeDictationLanguage: "es",
      additionalLanguages: ["es"],
    });
    expect(getMyDictationLanguage(state)).toBe("es");
  });

  it("follows the primary when the active language is the sentinel", () => {
    const state = makeState({
      primaryLanguage: "en",
      activeDictationLanguage: "primary",
    });
    expect(getMyDictationLanguage(state)).toBe("en");
  });

  it("follows the primary for a stale value (upgrade safety)", () => {
    const state = makeState({
      primaryLanguage: "en",
      activeDictationLanguage: "secondary",
    });
    expect(getMyDictationLanguage(state)).toBe("en");
  });

  it("passes auto through as the active language", () => {
    const state = makeState({
      primaryLanguage: "en",
      activeDictationLanguage: "auto",
    });
    expect(getMyDictationLanguage(state)).toBe("auto");
  });

  it("passes a keyboard-layout primary through when following the primary", () => {
    const state = makeState({
      primaryLanguage: "keyboard-layout",
      activeDictationLanguage: "primary",
    });
    expect(getMyDictationLanguage(state)).toBe("keyboard-layout");
  });
});

describe("getTranscriptionPrefs stale-selection guard", () => {
  it("does not resolve an inherited API key as a configured provider", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = "inherited";
    state.apiKeyById = Object.create({
      inherited: {
        id: "inherited",
        provider: "deepgram",
        keyFull: "not-an-own-key",
      },
    }) as AppState["apiKeyById"];
    expect(getTranscriptionPrefs(state).mode).toBe("local");
  });

  it("falls back to local mode when the selected provider is not transcription-capable (Ollama)", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = "ollama-key";
    state.apiKeyById["ollama-key"] = {
      id: "ollama-key",
      name: "Ollama",
      provider: "ollama",
      createdAt: "2026-06-03T00:00:00.000Z",
      keyFull: null,
      baseUrl: "http://127.0.0.1:11434",
      transcriptionModel: null,
    };

    const prefs = getTranscriptionPrefs(state);

    expect(prefs.mode).toBe("local");
    expect(prefs.warnings).toContain(
      "No transcription-capable API key selected.",
    );
  });

  it("preserves a valid transcription-capable selection (Deepgram)", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = "deepgram-key";
    state.apiKeyById["deepgram-key"] = {
      id: "deepgram-key",
      name: "Deepgram",
      provider: "deepgram",
      createdAt: "2026-06-03T00:00:00.000Z",
      keyFull: "dg-key",
      transcriptionModel: "nova-3",
    };

    const prefs = getTranscriptionPrefs(state);

    expect(prefs.mode).toBe("api");
    if (prefs.mode === "api") {
      expect(prefs.provider).toBe("deepgram");
      expect(prefs.apiKeyValue).toBe("dg-key");
    }
  });

  it("preserves keyless transcription-capable providers (Speaches)", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = "speaches-key";
    state.apiKeyById["speaches-key"] = {
      id: "speaches-key",
      name: "Speaches",
      provider: "speaches",
      createdAt: "2026-06-03T00:00:00.000Z",
      keyFull: null,
      baseUrl: "http://localhost:8000",
      transcriptionModel: "Systran/faster-whisper-large-v3",
    };

    const prefs = getTranscriptionPrefs(state);

    expect(prefs.mode).toBe("api");
    if (prefs.mode === "api") {
      expect(prefs.provider).toBe("speaches");
      expect(prefs.apiKeyValue).toBe("");
    }
  });
});

describe("getDictationSpeed", () => {
  const speedFor = (records: Partial<Transcription>[]) => {
    const state = structuredClone(INITIAL_APP_STATE);
    records.forEach((record, index) => {
      const id = String(index);
      state.transcriptions.transcriptionIds.push(id);
      state.transcriptionById[id] = {
        id,
        transcript: "one two",
        createdAt: "2026-11-29T00:00:00Z",
        createdByUserId: LOCAL_USER_ID,
        isDeleted: false,
        ...record,
      };
    });
    return getDictationSpeed(state);
  };

  it("uses captured duration without a saved audio file", () => {
    expect(speedFor([{ recordingDurationMs: 10_000 }])).toEqual({
      wpm: 14,
      sampleCount: 1,
    });
  });

  it("prefers captured duration over audio metadata", () => {
    expect(
      speedFor([
        {
          recordingDurationMs: 10_000,
          audio: { filePath: "audio.wav", durationMs: 60_000 },
        },
      ]),
    ).toEqual({ wpm: 14, sampleCount: 1 });
  });

  it.each([
    undefined,
    null,
    0,
    -1,
    NaN,
    Infinity,
    -Infinity,
    0.5,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
  ])("excludes unavailable or invalid duration %s", (recordingDurationMs) => {
    expect(speedFor([{ recordingDurationMs }])).toBeNull();
  });

  it.each([0, -1, NaN, Infinity, -Infinity])(
    "excludes invalid legacy duration %s",
    (durationMs) => {
      expect(
        speedFor([{ audio: { filePath: "audio.wav", durationMs } }]),
      ).toBeNull();
    },
  );

  it("falls back to legacy audio duration for null metadata", () => {
    expect(
      speedFor([
        {
          recordingDurationMs: null,
          audio: { filePath: "audio.wav", durationMs: 10_000 },
        },
      ]),
    ).toEqual({ wpm: 14, sampleCount: 1 });
  });

  it("preserves the per-dictation mean, padding boundary and eligible count", () => {
    expect(
      speedFor([
        { recordingDurationMs: 4_000 },
        { recordingDurationMs: 3_000 },
        { recordingDurationMs: 10_000, transcript: "[Transcription Failed]" },
        { recordingDurationMs: 10_000, transcript: "  " },
        {},
      ]),
    ).toEqual({ wpm: 44, sampleCount: 2 });
  });

  it("ignores failed transcription markers even when failed audio was retained", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    const transcription = (
      id: string,
      transcript: string,
      durationMs: number,
    ): Transcription => ({
      id,
      transcript,
      createdAt: "2026-10-08T12:00:00.000Z",
      createdByUserId: LOCAL_USER_ID,
      isDeleted: false,
      audio: { filePath: `preview://${id}`, durationMs },
    });
    state.transcriptionById.failed = transcription(
      "failed",
      "[Transcription Failed]",
      60_000,
    );
    state.transcriptionById.successful = transcription(
      "successful",
      "one two",
      10_000,
    );
    state.transcriptions.transcriptionIds = ["failed", "successful"];

    expect(getDictationSpeed(state)).toEqual({ wpm: 14, sampleCount: 1 });
  });

  it("returns the cached object for unchanged inputs and recomputes on identity change", () => {
    const record = (id: string, transcript: string): Transcription => ({
      id,
      transcript,
      createdAt: "2026-11-29T00:00:00Z",
      createdByUserId: LOCAL_USER_ID,
      isDeleted: false,
      recordingDurationMs: 10_000,
    });
    const state = structuredClone(INITIAL_APP_STATE);
    state.transcriptions.transcriptionIds = ["a"];
    state.transcriptionById.a = record("a", "one two");

    const first = getDictationSpeed(state);
    // Same slice references, as an unrelated store tick leaves them: the hot
    // path returns the cached object without walking the list again.
    expect(getDictationSpeed(state)).toBe(first);

    // A new transcriptionById reference, as an Immer content edit produces:
    // recompute and surface the new value.
    const edited = getDictationSpeed({
      ...state,
      transcriptionById: {
        ...state.transcriptionById,
        a: record("a", "one two three four"),
      },
    });
    expect(edited).not.toBe(first);
    expect(edited).toEqual({ wpm: 28, sampleCount: 1 });

    // Prime the cache on the original map, then change only the ID list, as a
    // remove produces. An omitted ID dependency would return the cached
    // nonempty result here and fail the assertion.
    void getDictationSpeed(state);
    expect(
      getDictationSpeed({
        ...state,
        transcriptions: { ...state.transcriptions, transcriptionIds: [] },
      }),
    ).toBeNull();
  });
});

describe("setUserPreferences realtime/review exclusivity", () => {
  it("normalizes a legacy dual-true pair loaded from disk (realtime wins)", () => {
    const draft = structuredClone(INITIAL_APP_STATE);
    const legacyBothOn = {
      userId: LOCAL_USER_ID,
      realtimeOutputEnabled: true,
      reviewBeforeInsert: true,
    } as unknown as UserPreferences;
    setUserPreferences(draft, legacyBothOn);
    expect(draft.userPrefs?.realtimeOutputEnabled).toBe(true);
    expect(draft.userPrefs?.reviewBeforeInsert).toBe(false);
    // The derived settings surface mirrors the same decision.
    expect(draft.settings.reviewBeforeInsert).toBe(false);
  });

  it("leaves single-true and dual-false pairs alone", () => {
    const draft = structuredClone(INITIAL_APP_STATE);
    setUserPreferences(draft, {
      userId: LOCAL_USER_ID,
      realtimeOutputEnabled: false,
      reviewBeforeInsert: true,
    } as unknown as UserPreferences);
    expect(draft.userPrefs?.reviewBeforeInsert).toBe(true);
    expect(draft.settings.reviewBeforeInsert).toBe(true);
  });
});

describe("getTranscriptionPrefs credential truthfulness", () => {
  it("falls back to local mode when credentialStatus needs re-entry even if keyFull is populated", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.apiKeyById["legacy-groq"] = {
      id: "legacy-groq",
      name: "Groq",
      provider: "groq",
      keyFull: "gsk_stale",
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    state.settings.aiTranscription = {
      ...state.settings.aiTranscription,
      mode: "api",
      selectedApiKeyId: "legacy-groq",
    };

    const prefs = getTranscriptionPrefs(state);
    expect(prefs.mode).toBe("local");
    expect(prefs.warnings).toContain(
      API_KEY_WARNING_CODES.transcriptionNeedsReentry,
    );
  });

  it("falls back to local mode when the selected API key needs re-entry with null keyFull", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.apiKeyById["legacy-groq"] = {
      id: "legacy-groq",
      name: "Groq",
      provider: "groq",
      keyFull: null,
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    state.settings.aiTranscription = {
      ...state.settings.aiTranscription,
      mode: "api",
      selectedApiKeyId: "legacy-groq",
    };

    const prefs = getTranscriptionPrefs(state);
    expect(prefs.mode).toBe("local");
    expect(prefs.warnings).toContain(
      API_KEY_WARNING_CODES.transcriptionNeedsReentry,
    );
  });

  it("emits localized-ready warning codes for unusable generative keys", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.apiKeyById["bad-endpoint"] = {
      id: "bad-endpoint",
      name: "Custom",
      provider: "openai-compatible",
      keyFull: "",
      credentialStatus: "invalid_format",
      credentialIssue: "missing_endpoint",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    state.settings.aiPostProcessing = {
      ...state.settings.aiPostProcessing,
      mode: "api",
      selectedApiKeyId: "bad-endpoint",
    };

    const prefs = getGenerativePrefs(state);
    expect(prefs.mode).toBe("none");
    expect(prefs.warnings).toContain(
      API_KEY_WARNING_CODES.postProcessingIncomplete,
    );
  });
});

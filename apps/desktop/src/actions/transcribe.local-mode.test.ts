import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { produceAppState, setAppState } from "../store";
import { getDefaultSystemTones, VERBATIM_TONE_ID } from "../utils/tone.utils";
import { KEYBOARD_LAYOUT_LANGUAGE } from "../utils/language.utils";
import { LOCAL_USER_ID } from "../utils/user.utils";
import type { Tone } from "@maus-inc/types";
import type { ToneConfig, ToneSnapshot } from "../utils/dictation-style.utils";
import type { LocalStyleProfilesConfig } from "../utils/local-style/local-style.types";
import { resolveLocalStyleProfileForTone } from "../utils/local-style/profiles.utils";

/** The snapshot a take records at capture, with only the fields a test names. */
const capture = (args: {
  id: string;
  kind: ToneSnapshot["kind"];
  localProfileId?: string | null;
  localProfile?: ToneSnapshot["localProfile"];
  cloudConfig?: ToneConfig | null;
  name?: string | null;
}): ToneSnapshot => ({
  id: args.id,
  kind: args.kind,
  localProfileId: args.localProfileId ?? null,
  localProfile: args.localProfile ?? null,
  cloudConfig: args.cloudConfig ?? null,
  name: args.name ?? null,
});

const { generateTextMock, getGenerateTextRepoMock, invokeMock } = vi.hoisted(
  () => ({
    generateTextMock: vi.fn(),
    getGenerateTextRepoMock: vi.fn(),
    invokeMock: vi.fn(),
  }),
);

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});

vi.mock("../repos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../repos")>();
  return {
    ...actual,
    getGenerateTextRepo: getGenerateTextRepoMock,
  };
});

vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
  }),
}));

const { postProcessTranscript } = await import("./transcribe.actions");
const { isUnstyledPostProcess } = await import("./transcriptions.actions");

const LONG_DICTATION =
  "um so basically we shipped the release today and the team is happy with it. " +
  "we we need to send the notes to everyone tomorrow morning before the standup. " +
  "please make sure the document includes the rollout plan, the risks we found, and the next steps.";

const tone = (overrides: Partial<Tone>): Tone => ({
  id: "custom",
  name: "Custom",
  promptTemplate: "Rewrite this in a friendly voice.",
  isSystem: false,
  createdAt: 0,
  sortOrder: 100,
  ...overrides,
});

const seed = (mutate: (draft: typeof INITIAL_APP_STATE) => void): void => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.aiPostProcessing.mode = "local";
  state.toneById = {};
  for (const systemTone of getDefaultSystemTones()) {
    state.toneById[systemTone.id] = systemTone;
  }
  mutate(state);
  setAppState(state, true);
};

describe("local-only post-processing", () => {
  beforeEach(() => {
    generateTextMock.mockReset();
    invokeMock.mockReset().mockResolvedValue("en");
    getGenerateTextRepoMock.mockReset().mockReturnValue({
      repo: { generateText: generateTextMock },
      apiKeyId: "key-1",
      provider: "openai",
      warnings: [],
    });
  });

  it("styles a dictation whose language follows the keyboard layout", async () => {
    seed((draft) => {
      draft.userById[LOCAL_USER_ID] = {
        id: LOCAL_USER_ID,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        name: "Tester",
        onboarded: true,
        playInteractionChime: true,
        hasFinishedTutorial: true,
        wordsThisMonth: 0,
        wordsTotal: 0,
        stylingMode: "manual",
        selectedToneId: "default",
        activeToneIds: ["default"],
        preferredLanguage: KEYBOARD_LAYOUT_LANGUAGE,
      };
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "default",
    });

    expect(invokeMock).toHaveBeenCalledWith("get_keyboard_language");
    expect(result.metadata.postProcessMode).toBe("local");
    expect(result.transcript).not.toBe(LONG_DICTATION);
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("honours Off switched while the keyboard read is pending", async () => {
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.userById[LOCAL_USER_ID] = {
        id: LOCAL_USER_ID,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        name: "Tester",
        onboarded: true,
        playInteractionChime: true,
        hasFinishedTutorial: true,
        wordsThisMonth: 0,
        wordsTotal: 0,
        stylingMode: "manual",
        selectedToneId: "default",
        activeToneIds: ["default"],
        preferredLanguage: KEYBOARD_LAYOUT_LANGUAGE,
      };
    });
    let releaseKeyboard: (value: string) => void = () => {};
    invokeMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          releaseKeyboard = resolve;
        }),
    );

    const pending = postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "default",
    });
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalled());

    // The take started in API mode, so the route is decided after the keyboard
    // read resolves. Off arriving in that window must still win.
    produceAppState((draft) => {
      draft.settings.aiPostProcessing.mode = "none";
    });
    releaseKeyboard("en");
    const result = await pending;

    // Off runs the on-device engine and never builds a provider client.
    expect(getGenerateTextRepoMock).not.toHaveBeenCalled();
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(result.metadata.postProcessMode).toBe("fast");
  });

  it("styles a long dictation without calling the provider", async () => {
    seed(() => undefined);

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "default",
      dictationLanguage: "en",
    });

    expect(result.transcript).not.toBe(LONG_DICTATION);
    expect(result.transcript.length).toBeGreaterThan(0);
    expect(result.metadata.postProcessMode).toBe("local");
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(getGenerateTextRepoMock).not.toHaveBeenCalled();
  });

  it("styles with the default style when the request names none", async () => {
    seed(() => undefined);

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: null,
      dictationLanguage: "en",
    });

    // The provider path reads a null tone as the default style, so Local mode
    // has to resolve the same one instead of reporting the dictation unstyled.
    expect(result.metadata.postProcessUnsupportedLocal).toBeFalsy();
    expect(result.metadata.postProcessMode).toBe("local");
    expect(result.transcript).not.toBe(LONG_DICTATION);
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("runs a local profile on device while API mode is selected", async () => {
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "My style",
            baseToneId: "default",
            overrides: { contractions: "expand" },
          },
        ],
      };
      draft.toneById["local:p1"] = tone({
        id: "local:p1",
        name: "My style",
        promptTemplate: "",
        localProfileId: "p1",
      });
    });

    const result = await postProcessTranscript({
      rawTranscript: "I can't go today.",
      toneId: "local:p1",
      dictationLanguage: "en",
    });

    expect(result.transcript).toBe("I cannot go today.");
    expect(result.metadata.postProcessMode).toBe("local");
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("leaves a prompt-only style unchanged and says why", async () => {
    seed((draft) => {
      draft.toneById["custom"] = tone({ id: "custom" });
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "custom",
      dictationLanguage: "en",
    });

    expect(result.transcript).toBe(LONG_DICTATION);
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocal).toBe(true);
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe("style");
    expect(result.warnings.join(" ")).toMatch(/needs a provider/i);
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("never sends a dictation to the provider while post-processing is off", async () => {
    // Off hid the provider controls but the action still built a repo and spent
    // a request. The local transform is the only thing that may run.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "none";
      draft.userById[LOCAL_USER_ID] = {
        id: LOCAL_USER_ID,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        name: "Tester",
        onboarded: true,
        playInteractionChime: true,
        hasFinishedTutorial: true,
        wordsThisMonth: 0,
        wordsTotal: 0,
      };
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "default",
    });

    expect(generateTextMock).not.toHaveBeenCalled();
    // Building the repo is the step that spends a key lookup and can add its
    // own warnings, so Off must not reach it either.
    expect(getGenerateTextRepoMock).not.toHaveBeenCalled();
    expect(result.metadata.postProcessMode).toBe("fast");
    expect(result.transcript).not.toBe(LONG_DICTATION);
    expect(result.transcript).toContain("we shipped the release today");
  });

  it("leaves a style with no local transform untouched while off", async () => {
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "none";
      draft.toneById["custom"] = tone({ id: "custom" });
      draft.userById[LOCAL_USER_ID] = {
        id: LOCAL_USER_ID,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        name: "Tester",
        onboarded: true,
        playInteractionChime: true,
        hasFinishedTutorial: true,
        wordsThisMonth: 0,
        wordsTotal: 0,
      };
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "custom",
    });

    expect(generateTextMock).not.toHaveBeenCalled();
    expect(getGenerateTextRepoMock).not.toHaveBeenCalled();
    expect(result.transcript).toBe(LONG_DICTATION);
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocalReason).toBeDefined();
  });

  it("leaves the saved local overrides out of the off path", async () => {
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "none";
      draft.settings.localStyleProfiles.builtIn.default = {
        contractions: "expand",
      };
      draft.userById[LOCAL_USER_ID] = {
        id: LOCAL_USER_ID,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        name: "Tester",
        onboarded: true,
        playInteractionChime: true,
        hasFinishedTutorial: true,
        wordsThisMonth: 0,
        wordsTotal: 0,
      };
    });

    const result = await postProcessTranscript({
      rawTranscript: "I can't go today.",
      toneId: "default",
    });

    // Off runs the fixed transform, so the Local-mode preference to expand
    // contractions never reaches a dictation made in Off.
    expect(result.transcript).toBe("I can't go today.");
    expect(result.metadata.postProcessMode).toBe("fast");
  });

  it("reports a deleted style as unavailable rather than as needing a provider", async () => {
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "local";
      draft.toneById["deleted-style"] = undefined as unknown as Tone;
    });

    const result = await postProcessTranscript({
      rawTranscript: "we shipped the release today",
      toneId: "deleted-style",
    });

    expect(result.transcript).toBe("we shipped the release today");
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe("profile");
    expect(getGenerateTextRepoMock).not.toHaveBeenCalled();
  });

  it("reports a style the registry could not load as unavailable", async () => {
    // The user-defined read failed, so the registry holds built-in styles only.
    // The named style may still exist, and the local branch must not claim it
    // was deleted.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "local";
      draft.tones.userTonesComplete = false;
    });

    const result = await postProcessTranscript({
      rawTranscript: "we shipped the release today",
      toneId: "cloud-style",
    });

    expect(result.transcript).toBe("we shipped the release today");
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe(
      "unavailable",
    );
  });

  it("returns verbatim text untouched in local mode", async () => {
    seed(() => undefined);

    const result = await postProcessTranscript({
      rawTranscript: "um we we need this",
      toneId: VERBATIM_TONE_ID,
      dictationLanguage: "en",
    });

    expect(result.transcript).toBe("um we we need this");
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocal).toBeFalsy();
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(getGenerateTextRepoMock).not.toHaveBeenCalled();
  });

  it("keeps the original text when cleanup would leave nothing", async () => {
    seed(() => undefined);

    const result = await postProcessTranscript({
      rawTranscript: "um uh er",
      toneId: "default",
      dictationLanguage: "en",
    });

    expect(result.transcript).toBe("um uh er");
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe("empty");
    expect(result.warnings.join(" ")).toMatch(/removed the whole transcript/i);
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("does not apply the English rules to another language", async () => {
    seed(() => undefined);

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "default",
      dictationLanguage: "de",
    });

    expect(result.transcript).toBe(LONG_DICTATION);
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe("language");
    expect(result.warnings.join(" ")).toMatch(/English only/i);
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("keeps a deleted local style on device instead of sending it to the provider", async () => {
    // The take recorded `local:p1`, and the profile was deleted while the take
    // was still in flight. The tone no longer resolves, and the id alone is the
    // record that this dictation was promised on-device styling.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.settings.localStyleProfiles = { builtIn: {}, custom: [] };
    });

    const result = await postProcessTranscript({
      rawTranscript: "I can't go today.",
      toneId: "local:p1",
      dictationLanguage: "en",
    });

    expect(generateTextMock).not.toHaveBeenCalled();
    expect(result.transcript).toBe("I can't go today.");
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocal).toBe(true);
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe("profile");
    expect(result.warnings.join(" ")).toMatch(/no longer available/i);
  });

  it("keeps a take that captured a local profile on device after the id is reused", async () => {
    // The take captured `local:p1` while p1 existed, and the profile was
    // deleted while the take was still in flight. A cloud style now holds that
    // id. Resolving the id again would send a dictation the person styled on
    // device to the provider, so the route reads what the take captured.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.settings.localStyleProfiles = { builtIn: {}, custom: [] };
      draft.toneById["local:p1"] = tone({
        id: "local:p1",
        promptTemplate: "Rewrite this.",
      });
    });
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ result: "Styled by the provider." }),
    });

    const result = await postProcessTranscript({
      rawTranscript: "I can't go today.",
      toneId: "local:p1",
      capturedTone: capture({ id: "local:p1", kind: "local" }),
      dictationLanguage: "en",
    });

    expect(generateTextMock).not.toHaveBeenCalled();
    expect(result.transcript).toBe("I can't go today.");
    expect(result.metadata.postProcessMode).toBe("none");
  });

  it("sends a take that captured a cloud style to the provider", async () => {
    // The capture says the style was a cloud one, so the id must not route it
    // to the engine even though it starts with the local prefix.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.toneById["local:mine"] = tone({ id: "local:mine" });
    });
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ result: "Styled by the provider." }),
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "local:mine",
      capturedTone: capture({
        id: "local:mine",
        kind: "cloud",
        cloudConfig: { kind: "style", stylePrompt: "Rewrite this." },
      }),
      dictationLanguage: "en",
    });

    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(result.metadata.postProcessMode).toBe("api");
  });

  it("sends a cloud-captured take to the provider when the mode switched to local", async () => {
    // The take captured a cloud style, and the person switched to Local before
    // it was post-processed. The captured kind wins, so it still goes to the
    // provider instead of being forced through the on-device engine.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "local";
      draft.toneById["cloud-1"] = tone({
        id: "cloud-1",
        promptTemplate: "Rewrite this.",
      });
    });
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ result: "Styled by the provider." }),
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "cloud-1",
      capturedTone: capture({
        id: "cloud-1",
        kind: "cloud",
        cloudConfig: { kind: "style", stylePrompt: "Rewrite this." },
      }),
      dictationLanguage: "en",
    });

    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(result.metadata.postProcessMode).toBe("api");
  });

  it("sends a take that captured a cloud style when a local profile now holds the id", async () => {
    // The capture says cloud, and a local profile has since taken the id. The
    // captured kind wins, so the take still goes to the provider.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.toneById["local:p1"] = tone({
        id: "local:p1",
        promptTemplate: "",
        localProfileId: "p1",
      });
    });
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ result: "Styled by the provider." }),
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "local:p1",
      capturedTone: capture({
        id: "local:p1",
        kind: "cloud",
        cloudConfig: { kind: "style", stylePrompt: "Rewrite this." },
      }),
      dictationLanguage: "en",
    });

    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(result.metadata.postProcessMode).toBe("api");
  });

  it("keeps a retranscription on device when the person selects a local style", async () => {
    // An API-mode row passes no captured kind, so the selected tone decides.
    // The local style it now carries must not send the transcript to the
    // provider. A locally captured row keeps its local route separately.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.toneById["local:p1"] = tone({
        id: "local:p1",
        promptTemplate: "",
        localProfileId: "p1",
      });
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "local:p1",
      dictationLanguage: "en",
    });

    expect(generateTextMock).not.toHaveBeenCalled();
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe("profile");
  });

  it("sends a cloud style that holds a local id to the provider", async () => {
    // A cloud tone id is an unrestricted string, so one can start with the
    // local prefix. It has a prompt, and the person picked it in API mode, so
    // the prefix must not route it to the engine.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.toneById["local:mine"] = tone({ id: "local:mine" });
    });
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ result: "Styled by the provider." }),
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "local:mine",
      dictationLanguage: "en",
    });

    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(result.transcript).toBe("Styled by the provider.");
    expect(result.metadata.postProcessMode).toBe("api");
  });

  it("reports a style that no longer exists instead of styling with another one", async () => {
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "deleted-style",
      dictationLanguage: "en",
    });

    expect(generateTextMock).not.toHaveBeenCalled();
    expect(result.transcript).toBe(LONG_DICTATION);
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe("profile");
  });

  it("marks a run with no provider as unstyled so a retranscription keeps polished text", async () => {
    // API mode with nothing configured and a dictation the local rules cannot
    // style. The row holds raw ASR, and a retranscription that read this as a
    // finished styling pass would replace text the person already had polished.
    getGenerateTextRepoMock.mockReturnValue({
      repo: null,
      apiKeyId: null,
      provider: null,
      warnings: ["No post-processing provider is configured."],
    });
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "default",
      dictationLanguage: "de",
    });

    expect(result.transcript).toBe(LONG_DICTATION);
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocal).toBe(true);
  });

  it("runs the captured profile after the style is rebound to another one", async () => {
    // The take captured profile p1. While it was in flight the person rebound
    // the style to p2, which expands contractions where p1 keeps them. The
    // capture is the choice the speaker made, so p1 still runs.
    seed((draft) => {
      draft.toneById["local:p1"] = tone({
        id: "local:p1",
        name: "Notes",
        promptTemplate: "",
        localProfileId: "p2",
      });
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "Notes",
            baseToneId: "notes",
            overrides: { contractions: "keep" },
          },
          {
            id: "p2",
            name: "Notes formal",
            baseToneId: "notes",
            overrides: { contractions: "expand" },
          },
        ],
      };
    });

    const result = await postProcessTranscript({
      rawTranscript: "we're shipping the release tomorrow",
      toneId: "local:p1",
      capturedTone: capture({
        id: "local:p1",
        kind: "local",
        localProfileId: "p1",
      }),
      dictationLanguage: "en",
    });

    expect(result.transcript).toContain("We're shipping the release tomorrow");
    expect(result.transcript).not.toContain("We are shipping");
    expect(result.metadata.postProcessMode).toBe("local");
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("styles with the captured profile after it is deleted", async () => {
    // The take captured profile p1, which keeps contractions. The person
    // deleted p1 while the take was in flight. The capture carries the
    // definition, so the words still come out the way they picked them.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "local";
      draft.settings.localStyleProfiles = { builtIn: {}, custom: [] };
      draft.toneById["local:p1"] = tone({
        id: "local:p1",
        promptTemplate: "",
        localProfileId: "p1",
      });
    });
    const capturedConfig: LocalStyleProfilesConfig = {
      builtIn: {},
      custom: [
        {
          id: "p1",
          name: "Notes",
          baseToneId: "notes",
          overrides: { contractions: "keep" },
        },
      ],
    };
    const capturedProfile = resolveLocalStyleProfileForTone(
      "local:p1",
      capturedConfig,
      "p1",
    );

    const result = await postProcessTranscript({
      rawTranscript: "we're shipping the release tomorrow",
      toneId: "local:p1",
      capturedTone: capture({
        id: "local:p1",
        kind: "local",
        localProfileId: "p1",
        localProfile: capturedProfile,
      }),
      dictationLanguage: "en",
    });

    expect(result.transcript).toContain("We're shipping the release tomorrow");
    expect(result.transcript).not.toContain("We are shipping");
    expect(result.metadata.postProcessMode).toBe("local");
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("keeps the fixed built-in base in Off mode despite a captured profile", async () => {
    // Off keeps the fixed built-in transforms. The take captured the resolved
    // profile of a built-in style, and that profile carries the overrides saved
    // for Local, so reading the capture here would let an edit made for Local
    // restyle an Off take.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "none";
      draft.settings.localStyleProfiles = {
        builtIn: { default: { contractions: "expand" } },
        custom: [],
      };
    });
    const capturedProfile = resolveLocalStyleProfileForTone(
      "default",
      { builtIn: { default: { contractions: "expand" } }, custom: [] },
      null,
    );

    const result = await postProcessTranscript({
      rawTranscript: "we're shipping the release tomorrow",
      toneId: "default",
      capturedTone: capture({
        id: "default",
        kind: "local",
        localProfile: capturedProfile,
      }),
      dictationLanguage: "en",
    });

    expect(result.transcript).toBe("We're shipping the release tomorrow.");
  });

  it("sends the captured cloud prompt after another style takes the id", async () => {
    // The take captured the style's prompt. A different style now holds the
    // same id with a different prompt, so resolving the id again would style
    // the words with a choice the speaker never made.
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
      draft.toneById["reused"] = tone({
        id: "reused",
        name: "Someone else's style",
        promptTemplate: "LIVE PROMPT THAT MUST NOT BE SENT",
      });
    });
    generateTextMock.mockResolvedValue({
      text: JSON.stringify({ result: "Styled by the provider." }),
    });

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "reused",
      capturedTone: capture({
        id: "reused",
        kind: "cloud",
        cloudConfig: {
          kind: "template",
          promptTemplate: "CAPTURED PROMPT THE SPEAKER PICKED",
        },
        name: "Captured style",
      }),
      dictationLanguage: "en",
    });

    expect(generateTextMock).toHaveBeenCalledTimes(1);
    expect(result.metadata.postProcessPrompt).toContain(
      "CAPTURED PROMPT THE SPEAKER PICKED",
    );
    expect(result.metadata.postProcessPrompt).not.toContain(
      "LIVE PROMPT THAT MUST NOT BE SENT",
    );
    expect(result.metadata.postProcessMode).toBe("api");
  });
  it("runs a custom local profile", async () => {
    seed((draft) => {
      draft.toneById["local:p1"] = tone({
        id: "local:p1",
        name: "Formal notes",
        promptTemplate: "",
        localProfileId: "p1",
      });
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "Formal notes",
            baseToneId: "notes",
            overrides: { register: "formal", contractions: "expand" },
          },
        ],
      };
    });

    const result = await postProcessTranscript({
      rawTranscript: "we're shipping the release tomorrow",
      toneId: "local:p1",
      dictationLanguage: "en",
    });

    expect(result.transcript).toContain("We are shipping the release tomorrow");
    expect(result.metadata.postProcessMode).toBe("local");
    expect(generateTextMock).not.toHaveBeenCalled();
  });
});

it("reports a style the registry could not load as unavailable", async () => {
  // The user-defined read failed, so the registry holds built-in styles only.
  // The named style may still exist, and the report must not claim it was
  // deleted.
  seed((draft) => {
    draft.settings.aiPostProcessing.mode = "api";
    draft.tones.userTonesComplete = false;
  });

  const result = await postProcessTranscript({
    rawTranscript: LONG_DICTATION,
    toneId: "cloud-style",
    dictationLanguage: "en",
  });

  expect(result.transcript).toBe(LONG_DICTATION);
  expect(result.metadata.postProcessUnsupportedLocalReason).toBe("unavailable");
  expect(generateTextMock).not.toHaveBeenCalled();
});

describe("provider failure on a take the local rules cannot style", () => {
  beforeEach(() => {
    generateTextMock.mockReset();
    invokeMock.mockReset().mockResolvedValue("de");
    getGenerateTextRepoMock.mockReset().mockReturnValue({
      repo: { generateText: generateTextMock },
      apiKeyId: "key-1",
      provider: "openai",
      warnings: [],
    });
  });

  it("delivers the raw take instead of blocking insertion", async () => {
    seed((draft) => {
      draft.settings.aiPostProcessing.mode = "api";
    });
    generateTextMock.mockRejectedValue(new Error("provider down"));

    const result = await postProcessTranscript({
      rawTranscript: LONG_DICTATION,
      toneId: "default",
      dictationLanguage: "de",
    });

    // The local rules are English-only, so there was no fallback to run. The
    // ASR text is still good, and leaving postProcessFailed set would have
    // gated insertion and cost the speaker the dictation.
    expect(generateTextMock).toHaveBeenCalled();
    expect(result.transcript).toBe(LONG_DICTATION);
    expect(result.metadata.postProcessFailed).toBe(false);
    // No fallback produced this text, so the row must not claim one did.
    expect(result.metadata.postProcessFallback).toBe(false);
    expect(result.metadata.postProcessMode).toBe("none");
    expect(result.metadata.postProcessUnsupportedLocalReason).toBe("language");
    expect(result.metadata.postProcessError).toBeTruthy();
    // The row holds raw ASR, so a retranscription must replace it.
    expect(isUnstyledPostProcess(result.metadata)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import type { Nullable, PillPlacement } from "@maus-inc/types";
import { createDefaultPreferences } from "../actions/user.actions";
import { fromLocalPreferences, toLocalPreferences } from "./preferences.repo";

const localPrefsWithActiveLanguage = (
  activeDictationLanguage: string | null,
) => ({
  ...toLocalPreferences(createDefaultPreferences()),
  activeDictationLanguage,
});

describe("legacy AI mode normalization", () => {
  it("maps the removed cloud transcription mode to local", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      transcriptionMode: "cloud",
    });
    expect(loaded.transcriptionMode).toBe("local");
  });

  it("maps the removed cloud agent mode to none", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      agentMode: "cloud",
    });
    expect(loaded.agentMode).toBe("none");
  });

  it("maps the removed cloud post-processing mode to none", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      postProcessingMode: "cloud",
    });
    expect(loaded.postProcessingMode).toBe("none");
  });

  it("maps the removed openclaw agent mode to none", () => {
    // A row written by a build that still stored the unfinished OpenClaw mode
    // must load as Off, never as a mode the runtime cannot run.
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      agentMode: "openclaw",
    });
    expect(loaded.agentMode).toBe("none");
  });

  it("keeps valid modes and unset modes untouched", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      transcriptionMode: "api",
      postProcessingMode: null,
      agentMode: "api",
    });
    expect(loaded.transcriptionMode).toBe("api");
    expect(loaded.postProcessingMode).toBeNull();
    expect(loaded.agentMode).toBe("api");
  });
});

describe("preferences round-trip", () => {
  it("preserves a non-primary active dictation language across load then save", () => {
    const loaded = fromLocalPreferences(localPrefsWithActiveLanguage("es"));
    expect(loaded.activeDictationLanguage).toBe("es");

    const saved = toLocalPreferences(loaded);
    expect(saved.activeDictationLanguage).toBe("es");
  });

  it("does not reset the active dictation language on an unrelated preference change", () => {
    const loaded = fromLocalPreferences(localPrefsWithActiveLanguage("es"));
    loaded.preferredMicrophone = "USB Microphone";

    const saved = toLocalPreferences(loaded);
    expect(saved.activeDictationLanguage).toBe("es");
    expect(saved.preferredMicrophone).toBe("USB Microphone");
  });

  it("writes the primary sentinel when no active dictation language is set", () => {
    const loaded = fromLocalPreferences(localPrefsWithActiveLanguage(null));
    expect(loaded.activeDictationLanguage).toBeNull();

    const saved = toLocalPreferences(loaded);
    expect(saved.activeDictationLanguage).toBe("primary");
  });

  it("round-trips a fully-populated UserPreferences", () => {
    const populated = {
      ...createDefaultPreferences(),
      transcriptionMode: "api" as const,
      transcriptionApiKeyId: "transcription-key",
      transcriptionDevice: "default-microphone",
      transcriptionModelSize: "large-v3",
      postProcessingMode: "api" as const,
      postProcessingApiKeyId: "pp-key",
      postProcessingOllamaUrl: "http://localhost:11434",
      postProcessingOllamaModel: "llama3.1",
      activeToneId: "tone-1",
      gotStartedAt: 1700000000000,
      gpuEnumerationEnabled: true,
      agentMode: "api" as const,
      agentModeApiKeyId: "agent-key",
      lastSeenFeature: "feature-x",
      activeDictationLanguage: "fr",
      preferredMicrophone: "Yeti X",
      ignoreUpdateDialog: true,
      incognitoModeEnabled: true,
      incognitoModeIncludeInStats: true,
      preserveAudioOnFailure: false,
      dictationLimitMinutes: 15,
      dictationPillVisibility: "persistent" as const,
      realtimeOutputEnabled: true,
      remoteOutputEnabled: true,
      remoteTargetDeviceId: "device-1",
      remoteReceiverPort: 9000,
      remoteReceiverAutoStart: true,
      dictationAudioDim: 0.5,
      pasteKeybind: "Ctrl+Shift+V",
      menuBarIconHidden: true,
      insertionMethod: "keystroke",
      typingSpeedMs: 25,
      pillResetMonitorStrategy: "cursor" as const,
      pillPlacement: "top" as const,
      alwaysRequestAdminOnStartup: true,
      startMinimized: true,
      handsFreeDelayMs: 2500,
    };

    const local = toLocalPreferences(populated);
    const reloaded = fromLocalPreferences(local);
    expect(reloaded).toEqual(populated);
  });

  it("keeps the pill boundary and loading choices across a restart reload", () => {
    const chosen = {
      ...createDefaultPreferences(),
      pillBoundaryDeformation: false,
      pillLoadingIndicator: "circular-only" as const,
    };

    const reloaded = fromLocalPreferences(toLocalPreferences(chosen));

    expect(reloaded.pillBoundaryDeformation).toBe(false);
    expect(reloaded.pillLoadingIndicator).toBe("circular-only");
  });
});

describe("fastStyleShortDictationsEnabled preference", () => {
  it("defaults to true when the local row omits the field", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      fastStyleShortDictationsEnabled: undefined,
    });
    expect(loaded.fastStyleShortDictationsEnabled).toBe(true);
  });

  it("preserves an explicit false across a round-trip", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      fastStyleShortDictationsEnabled: false,
    });
    expect(loaded.fastStyleShortDictationsEnabled).toBe(false);

    const saved = toLocalPreferences(loaded);
    expect(saved.fastStyleShortDictationsEnabled).toBe(false);
  });
});

describe("autoLearnDictionaryEnabled preference", () => {
  it("defaults to true when the local row omits the field", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      autoLearnDictionaryEnabled: undefined,
    });
    expect(loaded.autoLearnDictionaryEnabled).toBe(true);
  });

  it("preserves an explicit false across a round-trip", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      autoLearnDictionaryEnabled: false,
    });
    expect(loaded.autoLearnDictionaryEnabled).toBe(false);

    const saved = toLocalPreferences(loaded);
    expect(saved.autoLearnDictionaryEnabled).toBe(false);
  });
});

describe("startMinimized preference", () => {
  it("defaults to false when the local row omits the field", () => {
    // Every install that predates the preference reads it as off, which is how
    // those installs already launched.
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      startMinimized: undefined,
    });
    expect(loaded.startMinimized).toBe(false);
  });

  it("preserves an explicit true across a round-trip", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      startMinimized: true,
    });
    expect(loaded.startMinimized).toBe(true);

    const saved = toLocalPreferences(loaded);
    expect(saved.startMinimized).toBe(true);
  });
});

describe("autoLearnFromEditsEnabled preference", () => {
  it("defaults to false when the local row omits the field", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      autoLearnFromEditsEnabled: undefined,
    });
    expect(loaded.autoLearnFromEditsEnabled).toBe(false);
  });

  it("preserves an explicit true across a round-trip", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      autoLearnFromEditsEnabled: true,
    });
    expect(loaded.autoLearnFromEditsEnabled).toBe(true);

    const saved = toLocalPreferences(loaded);
    expect(saved.autoLearnFromEditsEnabled).toBe(true);
  });
});

describe("preserveAudioOnFailure preference", () => {
  it("defaults to true when the local row omits the field", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
    });
    expect(loaded.preserveAudioOnFailure).toBe(true);
  });

  it("preserves an explicit false across a round-trip", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({
      ...base,
      preserveAudioOnFailure: false,
    });
    expect(loaded.preserveAudioOnFailure).toBe(false);

    const saved = toLocalPreferences(loaded);
    expect(saved.preserveAudioOnFailure).toBe(false);
  });
});

describe("pillPlacement preference", () => {
  it("defaults to bottom when the local row omits the field", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
    });
    expect(loaded.pillPlacement).toBe("bottom");
  });

  it("preserves a top placement across a round-trip", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({ ...base, pillPlacement: "top" });
    expect(loaded.pillPlacement).toBe("top");

    const saved = toLocalPreferences(loaded);
    expect(saved.pillPlacement).toBe("top");
  });

  it("normalises an unknown placement to bottom", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({
      ...base,
      pillPlacement: "side" as unknown as Nullable<PillPlacement>,
    });
    expect(loaded.pillPlacement).toBe("bottom");
  });
});

describe("pillLoadingIndicator preference", () => {
  it("defaults to verbatim when the local row omits the field", () => {
    const { pillLoadingIndicator: _omitted, ...row } = toLocalPreferences(
      createDefaultPreferences(),
    );
    const loaded = fromLocalPreferences(
      row as Parameters<typeof fromLocalPreferences>[0],
    );
    expect(loaded.pillLoadingIndicator).toBe("verbatim");
  });

  it("preserves a circular indicator across a round-trip", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({
      ...base,
      pillLoadingIndicator: "circular",
    });
    expect(loaded.pillLoadingIndicator).toBe("circular");

    const saved = toLocalPreferences(loaded);
    expect(saved.pillLoadingIndicator).toBe("circular");
  });

  it("preserves the circular only indicator across a round-trip", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({
      ...base,
      pillLoadingIndicator: "circular-only",
    });
    expect(loaded.pillLoadingIndicator).toBe("circular-only");

    const saved = toLocalPreferences(loaded);
    expect(saved.pillLoadingIndicator).toBe("circular-only");
  });

  it("preserves the text only and line only indicators across a round-trip", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    for (const style of ["text-only", "line-only"] as const) {
      const loaded = fromLocalPreferences({
        ...base,
        pillLoadingIndicator: style,
      });
      expect(loaded.pillLoadingIndicator).toBe(style);
      expect(toLocalPreferences(loaded).pillLoadingIndicator).toBe(style);
    }
  });

  it("normalises an unknown indicator to verbatim", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({
      ...base,
      pillLoadingIndicator: "spinner" as unknown as Nullable<string>,
    });
    expect(loaded.pillLoadingIndicator).toBe("verbatim");
  });
});

describe("pillBoundaryDeformation preference", () => {
  it("defaults to on when the local row omits the field", () => {
    const { pillBoundaryDeformation: _omitted, ...row } = toLocalPreferences(
      createDefaultPreferences(),
    );
    const loaded = fromLocalPreferences(
      row as Parameters<typeof fromLocalPreferences>[0],
    );
    expect(loaded.pillBoundaryDeformation).toBe(true);
  });

  it("keeps an explicit off across a round-trip rather than defaulting it on", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({
      ...base,
      pillBoundaryDeformation: false,
    });
    expect(loaded.pillBoundaryDeformation).toBe(false);
    expect(toLocalPreferences(loaded).pillBoundaryDeformation).toBe(false);
  });

  it("keeps an explicit on across a round-trip", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({
      ...base,
      pillBoundaryDeformation: true,
    });
    expect(loaded.pillBoundaryDeformation).toBe(true);
    expect(toLocalPreferences(loaded).pillBoundaryDeformation).toBe(true);
  });
});

describe("updateChannel preference", () => {
  it("defaults to stable when the local row omits the field", () => {
    const loaded = fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
    });
    expect(loaded.updateChannel).toBe("stable");
  });

  it("preserves a beta channel across a round-trip", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({ ...base, updateChannel: "beta" });
    expect(loaded.updateChannel).toBe("beta");

    const saved = toLocalPreferences(loaded);
    expect(saved.updateChannel).toBe("beta");
  });

  it("normalises an unknown channel to stable", () => {
    const base = toLocalPreferences(createDefaultPreferences());
    const loaded = fromLocalPreferences({
      ...base,
      updateChannel: "nightly",
    });
    expect(loaded.updateChannel).toBe("stable");
  });
});

describe("hallucination filter default and persistence", () => {
  it("defaults hallucinationFilterEnabled to true for a fresh profile", () => {
    const prefs = createDefaultPreferences();
    expect(prefs.hallucinationFilterEnabled).toBe(true);
  });

  it("defaults an unset (null/missing) persisted value to true on load", () => {
    const local = toLocalPreferences(createDefaultPreferences());
    // Simulate a row from an older build that has no column value.
    delete (local as Record<string, unknown>).hallucinationFilterEnabled;
    const loaded = fromLocalPreferences(local);
    expect(loaded.hallucinationFilterEnabled).toBe(true);
  });

  it("preserves an explicit false across save then load", () => {
    // A user who turns the filter off must have it stay off after restart,
    // otherwise silence gating would re-enable itself.
    const prefs = {
      ...createDefaultPreferences(),
      hallucinationFilterEnabled: false,
    };
    const saved = toLocalPreferences(prefs);
    expect(saved.hallucinationFilterEnabled).toBe(false);
    const loaded = fromLocalPreferences(saved);
    expect(loaded.hallucinationFilterEnabled).toBe(false);
  });
});

describe("microphone readiness preferences", () => {
  const roundTrip = (patch: Record<string, unknown>) =>
    fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      ...patch,
    });

  it("defaults to the policy that shows no indicator between dictations", () => {
    const defaults = createDefaultPreferences();
    expect(defaults.keepMicrophoneReady).toBe(false);
    expect(defaults.microphoneLingerMs).toBe(0);
  });

  it("carries the readiness fields through a save and load", () => {
    const loaded = roundTrip({
      keepMicrophoneReady: true,
      microphonePrerollSeconds: 1.2,
      microphoneLingerMs: 5_000,
    });

    expect(loaded.keepMicrophoneReady).toBe(true);
    expect(loaded.microphonePrerollSeconds).toBe(1.2);
    expect(loaded.microphoneLingerMs).toBe(5_000);
  });

  it("drops a linger a build no longer accepts rather than holding at that value", () => {
    // A row written by a build with a longer cap, or a hand-edited one. Clamping
    // is the only option that keeps the promise that the window is bounded; the
    // alternative is an indicator lit for however long the row says.
    expect(roundTrip({ microphoneLingerMs: 900_000 }).microphoneLingerMs).toBe(
      30_000,
    );
  });

  it("treats a nonsense linger as no window", () => {
    // Every one of these would otherwise reach the recorder as a duration.
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, null]) {
      expect(roundTrip({ microphoneLingerMs: bad }).microphoneLingerMs).toBe(0);
    }
  });

  it("clamps the pre-roll and rejects a negative or missing one", () => {
    expect(
      roundTrip({ microphonePrerollSeconds: 9 }).microphonePrerollSeconds,
    ).toBe(2);
    expect(
      roundTrip({ microphonePrerollSeconds: -3 }).microphonePrerollSeconds,
    ).toBe(0);
    expect(
      roundTrip({ microphonePrerollSeconds: null }).microphonePrerollSeconds,
    ).toBe(0.5);
  });
});

describe("voice activation preferences", () => {
  const roundTrip = (patch: Record<string, unknown>) =>
    fromLocalPreferences({
      ...toLocalPreferences(createDefaultPreferences()),
      ...patch,
    });

  it("defaults to off and balanced", () => {
    const defaults = createDefaultPreferences();
    expect(defaults.voiceActivationEnabled).toBe(false);
    expect(defaults.voiceActivationSensitivity).toBe("balanced");
    expect(defaults.voiceActivationStartPhrase).toBeNull();
    expect(defaults.voiceActivationStopPhrase).toBeNull();
    expect(defaults.voiceActivationSamples).toBe("[]");
  });

  it("carries the voice activation fields through a save and load", () => {
    const saved = toLocalPreferences({
      ...createDefaultPreferences(),
      voiceActivationEnabled: true,
      voiceActivationStartPhrase: "hey maus",
      voiceActivationStopPhrase: "stop listening",
      voiceActivationSensitivity: "high",
      voiceActivationVisualFeedback: false,
      voiceActivationAudibleFeedback: false,
      voiceActivationRetainSamples: false,
      voiceActivationSamples:
        '[{"id":"a","kind":"start","durationMs":900,"createdAt":1}]',
    });
    const loaded = fromLocalPreferences(saved);

    expect(loaded.voiceActivationEnabled).toBe(true);
    expect(loaded.voiceActivationStartPhrase).toBe("hey maus");
    expect(loaded.voiceActivationStopPhrase).toBe("stop listening");
    expect(loaded.voiceActivationSensitivity).toBe("high");
    expect(loaded.voiceActivationVisualFeedback).toBe(false);
    expect(loaded.voiceActivationAudibleFeedback).toBe(false);
    expect(loaded.voiceActivationRetainSamples).toBe(false);
    expect(loaded.voiceActivationSamples).toContain('"start"');
  });

  it("maps an unknown sensitivity onto balanced", () => {
    expect(
      roundTrip({ voiceActivationSensitivity: "extreme" })
        .voiceActivationSensitivity,
    ).toBe("balanced");
  });
});

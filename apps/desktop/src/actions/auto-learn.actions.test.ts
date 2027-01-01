import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntlShape } from "react-intl";
import type { Transcription } from "@maus-inc/types";
import { sampleTranscription } from "../test/helpers/transcription-fixture";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";
import { createDefaultPreferences } from "./user.actions";

const { updateTranscription, createGlossaryTerms, getMyUserPreferences } =
  vi.hoisted(() => ({
    updateTranscription: vi.fn(),
    createGlossaryTerms: vi.fn(),
    getMyUserPreferences: vi.fn(),
  }));

vi.mock("../repos", () => ({
  getTranscriptionRepo: () => ({ updateTranscription }),
}));

vi.mock("./dictionary.actions", () => ({ createGlossaryTerms }));

vi.mock("../utils/user.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/user.utils")>()),
  getMyUserPreferences,
}));

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  verbose: vi.fn(),
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => loggerMock,
}));

const { intlFormatMessage } = vi.hoisted(() => ({
  /** Every descriptor the code under test asked the intl layer to format. */
  intlFormatMessage: vi.fn(),
}));

// Wrapped, never stubbed. `getIntl` passes an id-less descriptor through as its
// `defaultMessage`, so the string the action throws is identical whether it was
// routed through intl or written inline; only the recorded descriptors can tell
// the two apart.
vi.mock("../i18n/intl", async () => {
  const actual =
    await vi.importActual<typeof import("../i18n/intl")>("../i18n/intl");
  return {
    ...actual,
    getIntl: (...args: Parameters<typeof actual.getIntl>) => {
      const intl = actual.getIntl(...args);
      const realFormatMessage = intl.formatMessage;
      return {
        ...intl,
        formatMessage: (...format: Parameters<IntlShape["formatMessage"]>) => {
          intlFormatMessage(format[0]);
          return realFormatMessage(...format);
        },
      };
    },
  };
});

const { saveCorrectedTranscript } = await import("./auto-learn.actions");

/** The Error a call rejected with, so an assertion can read `error.message`. */
const rejectionOf = async (run: Promise<unknown>): Promise<Error> => {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the call to reject");
};

const seed = ({
  incognito = false,
  ephemeral = false,
  recoveryPending = null,
}: {
  incognito?: boolean;
  ephemeral?: boolean;
  recoveryPending?: boolean | null;
} = {}) => {
  const state = structuredClone(INITIAL_APP_STATE);
  const prefs = createDefaultPreferences();
  prefs.incognitoModeEnabled = incognito;
  prefs.autoLearnDictionaryEnabled = false;
  state.userPrefs = prefs;
  state.local.ephemeralSessionActive = ephemeral;
  state.transcriptionById["tx"] = {
    ...sampleTranscription("tx"),
    recoveryPending,
  };
  setAppState(state, true);
};

beforeEach(() => {
  vi.clearAllMocks();
  updateTranscription.mockImplementation((payload: Transcription) =>
    Promise.resolve(payload),
  );
  createGlossaryTerms.mockResolvedValue({ created: [], failed: 0 });
  getMyUserPreferences.mockReturnValue({ autoLearnDictionaryEnabled: false });
});

afterEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

describe("saveCorrectedTranscript persistence gate", () => {
  it("persists the correction when persistence is allowed", async () => {
    seed();

    await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: "my wife's name is Soniya",
    });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "tx",
        transcript: "my wife's name is Soniya",
      }),
      expect.any(Object),
    );
    expect(getAppState().transcriptionById["tx"]?.transcript).toBe(
      "my wife's name is Soniya",
    );
  });

  it.each([
    ["incognito mode", { incognito: true }],
    ["an ephemeral session", { ephemeral: true }],
  ])("keeps the correction in memory only during %s", async (_label, mode) => {
    // The privacy modes promise nothing about the session's transcripts is
    // written out, and editing a row is a write like any other.
    seed(mode);

    await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: "my wife's name is Soniya",
    });

    expect(updateTranscription).not.toHaveBeenCalled();
    expect(getAppState().transcriptionById["tx"]?.transcript).toBe(
      "my wife's name is Soniya",
    );
  });

  it("clears the pending recovery once the person supplies the text", async () => {
    seed({ recoveryPending: true });

    await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: "my wife's name is Soniya",
    });

    expect(getAppState().transcriptionById["tx"]?.recoveryPending).toBeNull();
    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({ recoveryPending: null }),
      expect.any(Object),
    );
  });

  it("marks a lost response as unconfirmed even when the transcript already committed", async () => {
    seed();
    const persisted: Transcription[] = [];
    const lost = new Error("response lost after commit");
    updateTranscription.mockImplementation((row: Transcription) => {
      persisted.push(row);
      return Promise.reject(lost);
    });
    const error = await rejectionOf(
      saveCorrectedTranscript({
        transcriptionId: "tx",
        correctedText: "my corrected transcript",
      }),
    );
    expect(error.name).toBe("UnconfirmedTranscriptSaveError");
    expect(error.cause).toBe(lost);
    expect(persisted[0]?.transcript).toBe("my corrected transcript");
    expect(getAppState().transcriptionById["tx"]?.transcript).toBe("hello");
    expect(createGlossaryTerms).not.toHaveBeenCalled();
  });

  it("restores the previous text when the write fails", async () => {
    seed();
    updateTranscription.mockRejectedValueOnce(new Error("write failed"));

    await expect(
      saveCorrectedTranscript({
        transcriptionId: "tx",
        correctedText: "my wife's name is Soniya",
      }),
    ).rejects.toThrow("The transcript update could not be confirmed.");

    expect(getAppState().transcriptionById["tx"]?.transcript).toBe("hello");
  });
});

describe("saveCorrectedTranscript glossary gate", () => {
  // The glossary is a second write, not a consequence of the first. Learned
  // terms are proper nouns lifted verbatim out of the corrected text, so a
  // transcript row that stayed in memory while its nouns went to the dictionary
  // would leave the sensitive content behind anyway.
  const learnable = "my wife's name is Soniya";

  it.each([
    ["incognito mode", { incognito: true }],
    ["an ephemeral session", { ephemeral: true }],
  ])("writes no glossary terms during %s", async (_label, mode) => {
    seed(mode);
    getMyUserPreferences.mockReturnValue({ autoLearnDictionaryEnabled: true });

    const result = await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: learnable,
    });

    expect(createGlossaryTerms).not.toHaveBeenCalled();
    expect(result.learnedTerms).toEqual([]);
    expect(result.failedTerms).toBe(0);
    // Not just an empty list. Without this the caller cannot tell "the
    // correction taught nothing" from "the mode refused the write", and the
    // toast reports a promise the code does not keep.
    expect(result.dictionarySuppressed).toBe(true);
  });

  // The positive control. Without it the pair above would also pass if
  // auto-learning never ran for this correction at all, which is the shape a
  // test-only fix takes.
  it.each(["incognito", "ephemeral"] as const)(
    "suppresses auto-learn if %s mode starts while the transcript write is pending",
    async (mode) => {
      seed();
      getMyUserPreferences.mockReturnValue({
        autoLearnDictionaryEnabled: true,
      });
      let resolveTranscriptWrite!: (transcription: Transcription) => void;
      updateTranscription.mockImplementationOnce(
        () =>
          new Promise<Transcription>((resolve) => {
            resolveTranscriptWrite = resolve;
          }),
      );

      const save = saveCorrectedTranscript({
        transcriptionId: "tx",
        correctedText: learnable,
      });
      expect(updateTranscription).toHaveBeenCalledOnce();

      // Model the privacy transition while the correction is still waiting on
      // its first native write. The already-dispatched transcript cannot be
      // recalled, but the later dictionary write has not started yet.
      const state = structuredClone(getAppState());
      if (mode === "incognito") {
        const userPrefs = state.userPrefs;
        if (!userPrefs) throw new Error("expected user preferences");
        state.userPrefs = {
          ...userPrefs,
          incognitoModeEnabled: true,
        };
      } else {
        state.local.ephemeralSessionActive = true;
      }
      setAppState(state, true);
      const [transcriptWrite] = updateTranscription.mock.calls;
      if (!transcriptWrite) throw new Error("expected a transcript write");
      resolveTranscriptWrite(transcriptWrite[0]);

      const result = await save;
      expect(createGlossaryTerms).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        learnedTerms: [],
        failedTerms: 0,
        dictionarySuppressed: true,
      });
    },
  );

  it("writes the glossary terms when persistence is allowed", async () => {
    seed();
    getMyUserPreferences.mockReturnValue({ autoLearnDictionaryEnabled: true });
    createGlossaryTerms.mockResolvedValue({
      created: [{ sourceValue: "Soniya" }],
      failed: 0,
    });

    const result = await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: learnable,
    });

    const lease = updateTranscription.mock.calls[0]?.[1];
    expect(lease).toBeDefined();
    expect(createGlossaryTerms).toHaveBeenCalledWith(["Soniya"], lease, {
      requiresPersistence: true,
    });
    expect(result.learnedTerms).toEqual(["Soniya"]);
    expect(result.dictionarySuppressed).toBe(false);
  });

  it("suppresses the glossary when a privacy mode is enabled during the history write", async () => {
    seed();
    getMyUserPreferences.mockReturnValue({ autoLearnDictionaryEnabled: true });
    updateTranscription.mockImplementationOnce(
      async (payload: Transcription) => {
        const prefs = createDefaultPreferences();
        prefs.incognitoModeEnabled = true;
        setAppState({ ...getAppState(), userPrefs: prefs }, true);
        return payload;
      },
    );

    const result = await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: learnable,
    });

    expect(createGlossaryTerms).not.toHaveBeenCalled();
    expect(result.dictionarySuppressed).toBe(true);
  });

  it("keeps a confirmed transcript when the subsequent dictionary operation rejects", async () => {
    seed();
    getMyUserPreferences.mockReturnValue({ autoLearnDictionaryEnabled: true });
    createGlossaryTerms.mockRejectedValue(
      new Error("dictionary response lost"),
    );

    const result = await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: learnable,
    });

    expect(updateTranscription).toHaveBeenCalledTimes(1);
    expect(createGlossaryTerms).toHaveBeenCalledTimes(1);
    expect(getAppState().transcriptionById["tx"]?.transcript).toBe(learnable);
    expect(result).toMatchObject({
      learnedTerms: [],
      failedTerms: null,
      dictionarySuppressed: false,
    });
  });

  it("does not claim a suppression when auto-learn was never wanted", async () => {
    // The flag describes a refused write, not a disabled feature. Reporting it
    // for an auto-learn-off user would put an Incognito explanation on a
    // correction that had nothing to learn anyway.
    seed({ incognito: true });
    getMyUserPreferences.mockReturnValue({ autoLearnDictionaryEnabled: false });

    const result = await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: learnable,
    });

    expect(result.dictionarySuppressed).toBe(false);
  });

  it("still honours auto-learn being switched off", async () => {
    // Guard against the gate being implemented by disabling the feature rather
    // than by refusing the write.
    seed();
    getMyUserPreferences.mockReturnValue({ autoLearnDictionaryEnabled: false });

    await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: learnable,
    });

    expect(updateTranscription).toHaveBeenCalled();
    expect(createGlossaryTerms).not.toHaveBeenCalled();
  });
});

describe("saveCorrectedTranscript error copy", () => {
  it("reports an unknown transcription through the intl layer", async () => {
    // `TranscriptionDetailsDialog` hands a thrown Error straight to the error
    // snackbar, which stringifies it.
    seed();

    const error = await rejectionOf(
      saveCorrectedTranscript({
        transcriptionId: "missing",
        correctedText: "anything",
      }),
    );

    expect(error.message).toBe("Transcription not found.");
    expect(intlFormatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ defaultMessage: "Transcription not found." }),
    );
    expect(updateTranscription).not.toHaveBeenCalled();
  });

  it("reports an empty correction through the intl layer", async () => {
    seed();

    const error = await rejectionOf(
      saveCorrectedTranscript({
        transcriptionId: "tx",
        correctedText: "   ",
      }),
    );

    expect(error.message).toBe("Transcript cannot be empty.");
    expect(intlFormatMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultMessage: "Transcript cannot be empty.",
      }),
    );
    expect(updateTranscription).not.toHaveBeenCalled();
  });
});

describe("transcript save failure logging", () => {
  it("does not log transcript text supplied by a rejected persistence error", async () => {
    seed();
    updateTranscription.mockRejectedValueOnce(
      new Error("private dictated correction"),
    );
    await rejectionOf(
      saveCorrectedTranscript({
        transcriptionId: "tx",
        correctedText: "private dictated correction",
      }),
    );
    expect(loggerMock.error).toHaveBeenCalledWith(
      "Could not confirm corrected transcript.",
    );
    expect(JSON.stringify(loggerMock.error.mock.calls)).not.toContain(
      "private dictated correction",
    );
  });

  it("does not log dictionary terms supplied by an auto-learn error", async () => {
    seed();
    getMyUserPreferences.mockReturnValue({ autoLearnDictionaryEnabled: true });
    createGlossaryTerms.mockRejectedValueOnce(
      new Error("private learned Soniya"),
    );
    const outcome = await saveCorrectedTranscript({
      transcriptionId: "tx",
      correctedText: "my wife's name is Soniya",
    });
    expect(outcome.failedTerms).toBeNull();
    expect(loggerMock.error).toHaveBeenCalledWith(
      "Could not confirm transcript auto-learn.",
    );
    expect(JSON.stringify(loggerMock.error.mock.calls)).not.toContain(
      "private learned Soniya",
    );
  });
});

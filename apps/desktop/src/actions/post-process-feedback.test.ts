import { describe, expect, it } from "vitest";
import { POST_PROCESS_ERROR_CATEGORY } from "./post-process-error-category";
import {
  getFastStyleTruncationMessage,
  getPostProcessFeedback,
  getPostProcessFeedbackToastAction,
  type PostProcessFeedbackMetadata,
} from "./post-process-feedback";

describe("getPostProcessFeedbackToastAction", () => {
  it.each([
    ["fix", "open_post_processing_settings"],
    ["history", "open_transcriptions"],
  ] as const)(
    "maps %s to its native toast action",
    (feedbackAction, toastAction) => {
      expect(getPostProcessFeedbackToastAction(feedbackAction)).toBe(
        toastAction,
      );
    },
  );
});

describe("getPostProcessFeedback", () => {
  it("explains an unstyled local run so a silent raw transcript cannot happen", () => {
    // Persistence off means no History row carries the warning, so the live
    // path has to say why nothing was styled.
    expect(
      getPostProcessFeedback(
        {
          postProcessMode: "none",
          postProcessUnsupportedLocal: true,
          postProcessUnsupportedLocalReason: "language",
        },
        "dictation",
      ),
    ).toEqual({
      kind: "unsupported-local",
      severity: "info",
      message:
        "Local styling supports English only, so this dictation was left unchanged.",
      action: "fix",
    });
  });

  it("reports the unsupported run, not a fallback, when the provider also failed", () => {
    // An API failure on a non-English dictation delivers raw text and keeps the
    // error for the report. Reading the error first claimed the local style had
    // been applied instead, which never ran.
    const feedback = getPostProcessFeedback(
      {
        postProcessMode: "none",
        postProcessError: "llm-failed",
        postProcessUnsupportedLocal: true,
        postProcessUnsupportedLocalReason: "language",
      },
      "dictation",
    );

    expect(feedback?.kind).toBe("unsupported-local");
  });

  it("names the reason an unsupported local run reported", () => {
    const messages = (["style", "profile", "error", "empty"] as const).map(
      (reason) =>
        getPostProcessFeedback(
          {
            postProcessUnsupportedLocal: true,
            postProcessUnsupportedLocalReason: reason,
          },
          "dictation",
        )?.message,
    );
    expect(new Set(messages).size).toBe(4);
  });

  it("does not claim the transcript was removed when no reason was recorded", () => {
    // An absent reason is not proof that cleanup removed every word, so the run
    // must not borrow the empty-cleanup sentence.
    const feedback = getPostProcessFeedback(
      { postProcessUnsupportedLocal: true },
      "dictation",
    );
    expect(feedback?.message).toMatch(/could not be applied/i);
    expect(feedback?.message).not.toMatch(/removed the whole transcript/i);
  });

  it("explains the provider cause when local styling succeeds and offers Fix", () => {
    expect(
      getPostProcessFeedback(
        {
          postProcessFailed: false,
          postProcessFallback: true,
          postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
        },
        "dictation",
      ),
    ).toEqual({
      kind: "local-fallback",
      severity: "info",
      message:
        "Online styling failed because the provider reported a quota or billing issue. Your local style was applied instead.",
      action: "fix",
    });
  });

  it("explains a complete failure and offers History without claiming quota expiry", () => {
    const feedback = getPostProcessFeedback(
      {
        postProcessFailed: true,
        postProcessFallback: false,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      },
      "dictation",
    );

    expect(feedback).toEqual({
      kind: "failed",
      severity: "error",
      message:
        "Styling failed because the provider request or usage limit was reached. The raw transcript is saved in History.",
      action: "history",
    });
    expect(feedback?.message).not.toContain("expired");
  });

  it("uses a safe default reason when a failure has no stored category", () => {
    expect(
      getPostProcessFeedback(
        { postProcessFailed: true, postProcessError: null },
        "dictation",
      )?.message,
    ).toBe(
      "Styling failed because the post-processing provider returned an error. The raw transcript is saved in History.",
    );
  });

  it("does not claim History when dictation could not be saved", () => {
    const feedback = getPostProcessFeedback(
      {
        postProcessFailed: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      },
      "dictation",
      { canRecoverFromHistory: false },
    );

    expect(feedback).toMatchObject({
      kind: "failed",
      severity: "error",
      message:
        "Styling failed because the provider request or usage limit was reached. The app did not insert the transcript or save it in History.",
      action: undefined,
    });
  });

  it("keeps the details reason neutral about whether this run was persisted", () => {
    expect(
      getPostProcessFeedback(
        {
          postProcessFailed: true,
          postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
        },
        "history-details",
      )?.message,
    ).toBe(
      "Styling failed because the provider request or usage limit was reached.",
    );
  });

  it("reports an unusable online reply without claiming insertion", () => {
    const feedback = getPostProcessFeedback(
      { postProcessFallback: true, postProcessError: null },
      "dictation",
    );

    expect(feedback).toEqual({
      kind: "unusable-response",
      severity: "info",
      message: "Online styling could not be used for this dictation.",
    });
    expect(feedback?.message).not.toContain("local style");
  });

  const quietOutcomes: [string, PostProcessFeedbackMetadata][] = [
    ["expected local styling", { postProcessMode: "fast" }],
    ["normal online success", { postProcessFailed: false }],
  ];

  it.each(quietOutcomes)("stays quiet for %s", (_label, metadata) => {
    expect(getPostProcessFeedback(metadata, "dictation")).toBeNull();
  });

  it("does not claim an unusable raw transcript was saved when persistence is disabled", () => {
    expect(
      getPostProcessFeedback(
        { postProcessFallback: true },
        "history-retranscription",
        {
          hasPreviousTranscript: false,
          unusableResponseType: "truncated",
          canRecoverFromHistory: false,
        },
      )?.message,
    ).toBe(
      "The provider reply was unusable. The raw transcript is available in this session, but it was not saved in History.",
    );
  });

  it("keeps a prior History transcript when a retranscription reply is unusable", () => {
    expect(
      getPostProcessFeedback(
        { postProcessFallback: true },
        "history-retranscription",
        {
          hasPreviousTranscript: true,
          unusableResponseType: "unreadable",
        },
      )?.message,
    ).toBe(
      "The unreadable styling reply was discarded, leaving the previous text in place.",
    );
  });

  it("says a rejected import row left nothing when styling fell back locally", () => {
    const feedback = getPostProcessFeedback(
      {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      },
      "audio-import",
      { canRecoverFromHistory: false, hasSessionRow: false },
    );

    // "Your local style was applied instead" would claim an applied style
    // over a transcript that is gone, so the rejected import reports the
    // failure and the missing save instead.
    expect(feedback).toMatchObject({
      kind: "failed",
      severity: "error",
      message:
        "Styling failed because the provider request or usage limit was reached. The transcript could not be saved in History.",
      action: undefined,
    });
  });

  it("keeps the local-fallback report for an incognito import", () => {
    const feedback = getPostProcessFeedback(
      {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      },
      "audio-import",
      { canRecoverFromHistory: false },
    );

    // The incognito import keeps a memory row holding the locally styled
    // text, so the applied-instead claim stays true there.
    expect(feedback).toMatchObject({
      kind: "local-fallback",
      severity: "info",
      action: "fix",
    });
  });

  it("says a rejected import row left no transcript anywhere", () => {
    expect(
      getPostProcessFeedback(
        {
          postProcessFailed: true,
          postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
        },
        "audio-import",
        { canRecoverFromHistory: false, hasSessionRow: false },
      )?.message,
    ).toBe(
      "Styling failed because the provider request or usage limit was reached. The transcript could not be saved in History.",
    );
  });

  it("says a rejected import row saved nothing when the reply was unusable", () => {
    expect(
      getPostProcessFeedback(
        { postProcessFallback: true, postProcessError: null },
        "audio-import",
        { canRecoverFromHistory: false, hasSessionRow: false },
      )?.message,
    ).toBe(
      "The online styling reply was unusable, and the transcript could not be saved in History.",
    );
  });

  it("keeps the session wording for an incognito import with no History row", () => {
    // hasSessionRow defaults to true: an incognito import still records a
    // memory row, so "available in this session" stays accurate there.
    expect(
      getPostProcessFeedback(
        { postProcessFallback: true, postProcessError: null },
        "audio-import",
        { canRecoverFromHistory: false },
      )?.message,
    ).toBe(
      "The online styling reply was unusable. The original transcript is available in this session, but was not saved in History.",
    );
  });
});

describe("getFastStyleTruncationMessage", () => {
  it("points to History for a truncated dictation", () => {
    expect(
      getFastStyleTruncationMessage(42, {
        canRecoverFromHistory: true,
        context: "dictation",
      }),
    ).toBe(
      "Fast styling left the last 42 characters of that dictation unstyled. The unstyled ending is in History.",
    );
  });

  it("uses audio wording for imports and retranscriptions", () => {
    expect(
      getFastStyleTruncationMessage(42, {
        canRecoverFromHistory: true,
        context: "audio",
      }),
    ).toBe(
      "Fast styling left the last 42 characters of the audio unstyled. The unstyled ending is in History.",
    );
  });

  it("does not promise History when persistence is disabled", () => {
    expect(
      getFastStyleTruncationMessage(42, {
        canRecoverFromHistory: false,
        context: "audio",
      }),
    ).toBe(
      "Fast styling left the last 42 characters unstyled. The app did not save them in History.",
    );
  });

  it.each([undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "stays quiet for invalid or empty truncation metadata (%s)",
    (droppedChars) => {
      expect(
        getFastStyleTruncationMessage(droppedChars, {
          canRecoverFromHistory: true,
          context: "audio",
        }),
      ).toBeNull();
    },
  );
});

describe("unsupported local feedback review findings", () => {
  it("names a style the registry could not load", () => {
    expect(
      getPostProcessFeedback(
        {
          postProcessUnsupportedLocal: true,
          postProcessUnsupportedLocalReason: "unavailable",
        },
        "dictation",
      )?.message,
    ).toBe(
      "This style could not be loaded, so the transcript was left unchanged.",
    );
  });

  it("says an unsaved import left no copy", () => {
    // The store rejected the import, so no History row and no session row hold
    // the text. "Left unchanged" alone would imply it is still reachable.
    expect(
      getPostProcessFeedback(
        {
          postProcessUnsupportedLocal: true,
          postProcessUnsupportedLocalReason: "profile",
        },
        "audio-import",
        { canRecoverFromHistory: false, hasSessionRow: false },
      )?.message,
    ).toBe(
      "This style is no longer available, so the transcript was left unchanged. The transcript could not be saved in History.",
    );
  });

  it("does not claim the original was kept when cleanup emptied an unsaved import", () => {
    // Cleanup removed every word and the store rejected the row, so nothing
    // holds the text. The empty-cleanup sentence would promise a copy that
    // does not exist.
    expect(
      getPostProcessFeedback(
        {
          postProcessUnsupportedLocal: true,
          postProcessUnsupportedLocalReason: "empty",
        },
        "audio-import",
        { canRecoverFromHistory: false, hasSessionRow: false },
      )?.message,
    ).toBe(
      "Local styling removed the whole transcript, and the store rejected the import, so no copy was kept.",
    );
  });

  it("keeps the empty-cleanup sentence when a session row holds the text", () => {
    expect(
      getPostProcessFeedback(
        {
          postProcessUnsupportedLocal: true,
          postProcessUnsupportedLocalReason: "empty",
        },
        "audio-import",
        { canRecoverFromHistory: false, hasSessionRow: true },
      )?.message,
    ).toBe(
      "Local styling removed the whole transcript, so the original text was kept.",
    );
  });

  it("keeps the short sentence when the import has a session row", () => {
    expect(
      getPostProcessFeedback(
        {
          postProcessUnsupportedLocal: true,
          postProcessUnsupportedLocalReason: "profile",
        },
        "audio-import",
        { canRecoverFromHistory: false, hasSessionRow: true },
      )?.message,
    ).toBe(
      "This style is no longer available, so the transcript was left unchanged.",
    );
  });
});

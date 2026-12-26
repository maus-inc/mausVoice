import { defineMessage, type MessageDescriptor } from "react-intl";
import { getIntl } from "../i18n/intl";
import type { ToastAction } from "../types/toast.types";
import { postProcessErrorReason } from "./post-process-error-category";

export type PostProcessFeedbackContext =
  "dictation" | "history-retranscription" | "history-details" | "audio-import";

export type PostProcessFeedbackAction = "fix" | "history";

export const getPostProcessFeedbackToastAction = (
  action: PostProcessFeedbackAction,
): ToastAction =>
  action === "fix" ? "open_post_processing_settings" : "open_transcriptions";

export type PostProcessFeedback = {
  kind: "local-fallback" | "failed" | "unusable-response" | "unsupported-local";
  severity: "info" | "error";
  message: string;
  action?: PostProcessFeedbackAction;
};

export type PostProcessFeedbackMetadata = {
  postProcessMode?: string | null;
  postProcessFailed?: boolean | null;
  postProcessFallback?: boolean | null;
  postProcessError?: string | null;
  postProcessUnsupportedLocal?: boolean | null;
  postProcessUnsupportedLocalReason?: PostProcessUnsupportedReason | null;
};

import type { PostProcessUnsupportedReason } from "../types/transcription-metadata.types";

export type { PostProcessUnsupportedReason };

// One sentence per reason, shared by the History warning and the live toast so
// the two surfaces cannot drift. Each stays a literal `defaultMessage` so the
// extractor ships it.
const UNSUPPORTED_REASON_MESSAGES: Record<
  PostProcessUnsupportedReason,
  MessageDescriptor
> = {
  language: defineMessage({
    defaultMessage:
      "Local styling supports English only, so this dictation was left unchanged.",
  }),
  style: defineMessage({
    defaultMessage:
      "This style needs a provider, so the transcript was left unchanged.",
  }),
  profile: defineMessage({
    defaultMessage:
      "This style is no longer available, so the transcript was left unchanged.",
  }),
  // A tone read that failed leaves the registry without the user's styles. The
  // style may still exist, so the run must not claim it was deleted.
  unavailable: defineMessage({
    defaultMessage:
      "This style could not be loaded, so the transcript was left unchanged.",
  }),
  error: defineMessage({
    defaultMessage:
      "Local styling failed, so the transcript was left unchanged.",
  }),
  empty: defineMessage({
    defaultMessage:
      "Local styling removed the whole transcript, so the original text was kept.",
  }),
};

// A run recorded as unsupported without a reason is not proof that cleanup
// removed every word, so it must not borrow the empty-cleanup sentence.
const UNKNOWN_UNSUPPORTED_MESSAGE = defineMessage({
  defaultMessage:
    "Local styling could not be applied, so the transcript was left unchanged.",
});

/** The sentence that explains an unstyled local run, localized. */
export const localUnsupportedMessage = (
  reason: PostProcessUnsupportedReason | null | undefined,
): string =>
  getIntl().formatMessage(
    reason ? UNSUPPORTED_REASON_MESSAGES[reason] : UNKNOWN_UNSUPPORTED_MESSAGE,
  );

const LOCAL_FALLBACK_MESSAGE = defineMessage({
  defaultMessage:
    "Online styling failed because {reason}. Your local style was applied instead.",
});
const STYLING_FAILED_MESSAGE = defineMessage({
  defaultMessage:
    "Styling failed because {reason}. The raw transcript is saved in History.",
});
const STYLING_FAILED_HISTORY_DETAILS_MESSAGE = defineMessage({
  defaultMessage: "Styling failed because {reason}.",
});
const STYLING_FAILED_WITHOUT_HISTORY_DICTATION_MESSAGE = defineMessage({
  defaultMessage:
    "Styling failed because {reason}. The app did not insert the transcript or save it in History.",
});
// The run's raw transcript still sits on the session's History row; only
// the permanent copy is missing, so the wording must not claim History lost it.
const STYLING_FAILED_WITHOUT_HISTORY_MESSAGE = defineMessage({
  defaultMessage:
    "Styling failed because {reason}. The raw transcript is available in this session, but was not saved in History.",
});
const UNUSABLE_DICTATION_MESSAGE = defineMessage({
  defaultMessage: "Online styling could not be used for this dictation.",
});
const UNUSABLE_HISTORY_MESSAGE = defineMessage({
  defaultMessage:
    "The provider reply was unusable, so the previous transcript was kept.",
});
const UNUSABLE_HISTORY_WITHOUT_PREVIOUS_TEXT_MESSAGE = defineMessage({
  defaultMessage:
    "The provider reply was unusable, so the raw transcript was saved instead.",
});
const UNUSABLE_HISTORY_WITHOUT_PERSISTENCE_MESSAGE = defineMessage({
  defaultMessage:
    "The provider reply was unusable. The raw transcript is available in this session, but it was not saved in History.",
});
const UNUSABLE_HISTORY_TRUNCATED_MESSAGE = defineMessage({
  defaultMessage:
    "The incomplete styling reply was discarded at the model's output limit. The previous text was kept.",
});
const UNUSABLE_HISTORY_TRUNCATED_WITHOUT_PREVIOUS_TEXT_MESSAGE = defineMessage({
  defaultMessage:
    "The truncated styling reply was discarded at the model's output limit. The raw transcript was saved instead.",
});
const UNUSABLE_HISTORY_UNREADABLE_MESSAGE = defineMessage({
  defaultMessage:
    "The unreadable styling reply was discarded, leaving the previous text in place.",
});
const UNUSABLE_HISTORY_UNREADABLE_WITHOUT_PREVIOUS_TEXT_MESSAGE = defineMessage(
  {
    defaultMessage:
      "The invalid styling reply was discarded, and the raw transcript was saved instead.",
  },
);
const UNUSABLE_IMPORT_MESSAGE = defineMessage({
  defaultMessage:
    "The original transcript was saved because the online styling reply was unusable.",
});
// The import row was never stored, either because the store rejected it while
// persistence was allowed or because the clear gate blocked its memory write.
// Unlike the incognito case there is no session row holding the transcript, so
// nothing can be promised in this session or in History.
const STYLING_FAILED_IMPORT_UNSAVED_MESSAGE = defineMessage({
  defaultMessage:
    "Styling failed because {reason}. The transcript could not be saved in History.",
});
const UNSUPPORTED_IMPORT_UNSAVED_MESSAGE = defineMessage({
  defaultMessage: "{reason} The transcript could not be saved in History.",
});
// The empty-cleanup sentence promises the original text was kept, which is
// false when the store rejected the import: cleanup removed every word and
// neither History nor the session holds a copy.
const UNSUPPORTED_IMPORT_EMPTY_UNSAVED_MESSAGE = defineMessage({
  defaultMessage:
    "Local styling removed the whole transcript, and the store rejected the import, so no copy was kept.",
});
const UNUSABLE_IMPORT_UNSAVED_MESSAGE = defineMessage({
  defaultMessage:
    "The online styling reply was unusable, and the transcript could not be saved in History.",
});
// The import keeps a session-only History row with the original transcript,
// so say it is available for now rather than claim History never got it.
const UNUSABLE_IMPORT_WITHOUT_HISTORY_MESSAGE = defineMessage({
  defaultMessage:
    "The online styling reply was unusable. The original transcript is available in this session, but was not saved in History.",
});
const FAST_STYLE_TRUNCATION_DICTATION_MESSAGE = defineMessage({
  defaultMessage:
    "Fast styling left the last {droppedChars} characters of that dictation unstyled. The unstyled ending is in History.",
});
const FAST_STYLE_TRUNCATION_AUDIO_MESSAGE = defineMessage({
  defaultMessage:
    "Fast styling left the last {droppedChars} characters of the audio unstyled. The unstyled ending is in History.",
});
const FAST_STYLE_TRUNCATION_WITHOUT_HISTORY_MESSAGE = defineMessage({
  defaultMessage:
    "Fast styling left the last {droppedChars} characters unstyled. The app did not save them in History.",
});

type PostProcessFeedbackOptions = {
  hasPreviousTranscript?: boolean;
  unusableResponseType?: "truncated" | "unreadable";
  canRecoverFromHistory?: boolean;
  /**
   * Whether an unpersisted run still left its row on the session's in-memory
   * History list. Only audio-import can report false: an incognito import
   * records a memory row, but an import the store rejected leaves nothing.
   */
  hasSessionRow?: boolean;
};

const UNUSABLE_IMPORT_BY_PERSISTENCE = {
  recoverable: UNUSABLE_IMPORT_MESSAGE,
  ephemeral: UNUSABLE_IMPORT_WITHOUT_HISTORY_MESSAGE,
} as const;

const getImportUnusableMessage = (
  options: PostProcessFeedbackOptions,
): MessageDescriptor => {
  if (options.canRecoverFromHistory !== false) {
    return UNUSABLE_IMPORT_BY_PERSISTENCE.recoverable;
  }
  return (options.hasSessionRow ?? true)
    ? UNUSABLE_IMPORT_BY_PERSISTENCE.ephemeral
    : UNUSABLE_IMPORT_UNSAVED_MESSAGE;
};

// For each reply failure type, the wording when the row already holds text
// and the wording when it does not.
const UNUSABLE_HISTORY_MESSAGES_BY_TYPE: Record<
  "truncated" | "unreadable" | "generic",
  readonly [MessageDescriptor, MessageDescriptor]
> = {
  truncated: [
    UNUSABLE_HISTORY_TRUNCATED_MESSAGE,
    UNUSABLE_HISTORY_TRUNCATED_WITHOUT_PREVIOUS_TEXT_MESSAGE,
  ],
  unreadable: [
    UNUSABLE_HISTORY_UNREADABLE_MESSAGE,
    UNUSABLE_HISTORY_UNREADABLE_WITHOUT_PREVIOUS_TEXT_MESSAGE,
  ],
  generic: [
    UNUSABLE_HISTORY_MESSAGE,
    UNUSABLE_HISTORY_WITHOUT_PREVIOUS_TEXT_MESSAGE,
  ],
};

const needsUnrecoverableHistoryWording = (
  options: PostProcessFeedbackOptions,
  hasPreviousTranscript: boolean,
): boolean => !hasPreviousTranscript && options.canRecoverFromHistory === false;

const getHistoryUnusableMessage = (
  options: PostProcessFeedbackOptions,
): MessageDescriptor => {
  const hasPreviousTranscript = options.hasPreviousTranscript ?? true;
  if (needsUnrecoverableHistoryWording(options, hasPreviousTranscript)) {
    return UNUSABLE_HISTORY_WITHOUT_PERSISTENCE_MESSAGE;
  }
  const pair =
    UNUSABLE_HISTORY_MESSAGES_BY_TYPE[
      options.unusableResponseType ?? "generic"
    ];
  return pair[hasPreviousTranscript ? 0 : 1];
};

const getUnusableResponseMessage = (
  context: PostProcessFeedbackContext,
  options: PostProcessFeedbackOptions,
): MessageDescriptor => {
  if (context === "dictation") return UNUSABLE_DICTATION_MESSAGE;
  if (context === "audio-import") return getImportUnusableMessage(options);
  return getHistoryUnusableMessage(options);
};

const getUnsavedFailedMessageDescriptor = (
  context: PostProcessFeedbackContext,
  hasSessionRow: boolean,
): MessageDescriptor => {
  if (context === "dictation") {
    return STYLING_FAILED_WITHOUT_HISTORY_DICTATION_MESSAGE;
  }
  if (context === "audio-import" && !hasSessionRow) {
    return STYLING_FAILED_IMPORT_UNSAVED_MESSAGE;
  }
  return STYLING_FAILED_WITHOUT_HISTORY_MESSAGE;
};

const getFailedMessageDescriptor = (
  context: PostProcessFeedbackContext,
  options: { canRecoverFromHistory: boolean; hasSessionRow: boolean },
): MessageDescriptor => {
  if (context === "history-details")
    return STYLING_FAILED_HISTORY_DETAILS_MESSAGE;
  if (options.canRecoverFromHistory) return STYLING_FAILED_MESSAGE;
  return getUnsavedFailedMessageDescriptor(context, options.hasSessionRow);
};

const getFailedFeedback = (
  metadata: PostProcessFeedbackMetadata,
  context: PostProcessFeedbackContext,
  options: PostProcessFeedbackOptions,
): PostProcessFeedback => {
  const intl = getIntl();
  const canRecoverFromHistory = options.canRecoverFromHistory ?? true;
  const reason = intl.formatMessage(
    postProcessErrorReason(metadata.postProcessError),
  );
  const message = getFailedMessageDescriptor(context, {
    canRecoverFromHistory,
    hasSessionRow: options.hasSessionRow ?? true,
  });
  return {
    kind: "failed",
    severity: "error",
    message: intl.formatMessage(message, { reason }),
    action: canRecoverFromHistory ? "history" : undefined,
  };
};

const getLocalFallbackFeedback = (
  metadata: PostProcessFeedbackMetadata,
  context: PostProcessFeedbackContext,
  options: PostProcessFeedbackOptions,
): PostProcessFeedback => {
  const intl = getIntl();
  const reason = intl.formatMessage(
    postProcessErrorReason(metadata.postProcessError),
  );
  // An import whose row the store rejected while persistence was allowed left
  // no copy of the transcript anywhere, so "your local style was applied
  // instead" would claim an applied style over a text that is gone. The
  // dictation and History contexts always have their text: dictation inserts
  // it, and the retranscription and details contexts run from a stored row.
  if (
    context === "audio-import" &&
    options.canRecoverFromHistory === false &&
    options.hasSessionRow === false
  ) {
    return {
      kind: "failed",
      severity: "error",
      message: intl.formatMessage(STYLING_FAILED_IMPORT_UNSAVED_MESSAGE, {
        reason,
      }),
      action: undefined,
    };
  }
  return {
    kind: "local-fallback",
    severity: "info",
    message: intl.formatMessage(LOCAL_FALLBACK_MESSAGE, { reason }),
    action: "fix",
  };
};

const isExceptionalPostProcess = (
  metadata: PostProcessFeedbackMetadata,
): boolean =>
  Boolean(metadata.postProcessFailed) ||
  Boolean(metadata.postProcessFallback) ||
  Boolean(metadata.postProcessUnsupportedLocal);

/**
 * Describe only exceptional post-processing outcomes. Expected local styling
 * and normal online success return null and stay quiet.
 */
export const getPostProcessFeedback = (
  metadata: PostProcessFeedbackMetadata,
  context: PostProcessFeedbackContext,
  options: PostProcessFeedbackOptions = {},
): PostProcessFeedback | null => {
  if (!isExceptionalPostProcess(metadata)) {
    return null;
  }

  if (metadata.postProcessFailed) {
    return getFailedFeedback(metadata, context, options);
  }
  if (metadata.postProcessUnsupportedLocal) {
    // Nothing styled the run, so the person has to hear why. Before this the
    // explanation lived only in the History row's warnings, and a dictation
    // with persistence off reached the user as silent raw text. This outranks
    // the retained provider error, because that error means the online request
    // failed and no fallback ran: "your local style was applied instead" would
    // be false for a run that delivered raw text.
    const unsupported = localUnsupportedMessage(
      metadata.postProcessUnsupportedLocalReason,
    );
    // An import the store rejected left no copy of the transcript anywhere, so
    // "left unchanged" alone would imply the text is still reachable.
    const importHasNoCopy =
      context === "audio-import" &&
      options.canRecoverFromHistory === false &&
      options.hasSessionRow === false;
    const unsavedImportMessage =
      metadata.postProcessUnsupportedLocalReason === "empty"
        ? getIntl().formatMessage(UNSUPPORTED_IMPORT_EMPTY_UNSAVED_MESSAGE)
        : getIntl().formatMessage(UNSUPPORTED_IMPORT_UNSAVED_MESSAGE, {
            reason: unsupported,
          });
    const message = importHasNoCopy ? unsavedImportMessage : unsupported;
    return {
      kind: "unsupported-local",
      severity: "info",
      message,
      action: "fix",
    };
  }
  if (metadata.postProcessError) {
    return getLocalFallbackFeedback(metadata, context, options);
  }

  return {
    kind: "unusable-response",
    severity: "info",
    message: getIntl().formatMessage(
      getUnusableResponseMessage(context, options),
    ),
  };
};

type FastStyleTruncationOptions = {
  canRecoverFromHistory: boolean;
  context: "dictation" | "audio";
};

const hasDroppedTail = (
  droppedChars: number | null | undefined,
): droppedChars is number =>
  typeof droppedChars === "number" &&
  Number.isFinite(droppedChars) &&
  droppedChars > 0;

const getFastStyleTruncationDescriptor = (
  options: FastStyleTruncationOptions,
): MessageDescriptor => {
  if (!options.canRecoverFromHistory) {
    return FAST_STYLE_TRUNCATION_WITHOUT_HISTORY_MESSAGE;
  }
  return options.context === "dictation"
    ? FAST_STYLE_TRUNCATION_DICTATION_MESSAGE
    : FAST_STYLE_TRUNCATION_AUDIO_MESSAGE;
};

/**
 * Describe a fast-style result that reports an unstyled tail. Source-specific
 * wording stays accurate for dictation and saved audio, while the no-History
 * variant avoids promising a durable recovery path.
 */
export const getFastStyleTruncationMessage = (
  droppedChars: number | null | undefined,
  options: FastStyleTruncationOptions,
): string | null => {
  if (!hasDroppedTail(droppedChars)) return null;
  return getIntl().formatMessage(getFastStyleTruncationDescriptor(options), {
    droppedChars,
  });
};

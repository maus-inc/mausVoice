import type { Transcription } from "@maus-inc/types";
import { UnconfirmedTranscriptSaveError } from "../utils/transcript-save-error";
import { getRec } from "@maus-inc/utilities";
import { getIntl } from "../i18n/intl";
import { getTranscriptionRepo } from "../repos";
import { getAppState, produceAppState } from "../store";
import { extractAutoLearnTerms } from "../utils/auto-learn.utils";
import { collectTermValues } from "../utils/app.utils";
import { isPersistenceAllowed } from "../utils/incognito.utils";
import { getLogger } from "../utils/log.utils";
import { getMyUserPreferences } from "../utils/user.utils";
import {
  type LocalDataWriteLease,
  withLocalDataWrite,
} from "../utils/local-data-write-gate";
import { createGlossaryTerms } from "./dictionary.actions";

export type SaveCorrectedTranscriptResult = {
  /** Glossary terms that were auto-learned from the correction. */
  learnedTerms: string[];
  /** Unconfirmed inserts, or null when a dictionary operation aborted without a count. */
  failedTerms: number | null;
  /**
   * Auto-learn was wanted but the glossary write was refused, so the caller can
   * say why the dictionary stayed empty. Without this the caller can only see an
   * empty list, which is indistinguishable from a correction that taught it
   * nothing -- and "Incognito is on" is the whole explanation.
   */
  dictionarySuppressed: boolean;
};

const learnTermsFromCorrection = async (
  original: string,
  corrected: string,
  lease: LocalDataWriteLease,
): Promise<{ learnedTerms: string[]; failedTerms: number }> => {
  const state = getAppState();
  const existingTerms = collectTermValues(state);

  const { learnedTerms } = extractAutoLearnTerms({
    original,
    corrected,
    existingTerms,
  });

  if (learnedTerms.length === 0) {
    return { learnedTerms: [], failedTerms: 0 };
  }

  // A rejected insert can have committed before its response was lost. The
  // count is unconfirmed, not proof that those terms were never saved.
  const { created, failed } = await createGlossaryTerms(learnedTerms, lease, {
    requiresPersistence: true,
  });
  return {
    learnedTerms: created.map((term) => term.sourceValue),
    failedTerms: failed,
  };
};

const NO_LEARNED_TERMS: SaveCorrectedTranscriptResult = {
  learnedTerms: [],
  failedTerms: 0,
  dictionarySuppressed: false,
};

const SUPPRESSED_LEARNED_TERMS: SaveCorrectedTranscriptResult = {
  ...NO_LEARNED_TERMS,
  dictionarySuppressed: true,
};

const UNCONFIRMED_LEARNED_TERMS: SaveCorrectedTranscriptResult = {
  ...NO_LEARNED_TERMS,
  failedTerms: null,
};

const isAutoLearnEnabled = (): boolean =>
  getMyUserPreferences(getAppState())?.autoLearnDictionaryEnabled ?? true;

const requireTranscription = (transcriptionId: string) => {
  const transcription = getRec(
    getAppState().transcriptionById,
    transcriptionId,
  );
  if (transcription) return transcription;
  // The details dialog hands a thrown `Error` straight to the error snackbar,
  // so the sentence has to come from the intl layer rather than being written
  // out here.
  throw new Error(
    getIntl().formatMessage({ defaultMessage: "Transcription not found." }),
  );
};

const confirmCorrectedTranscript = async ({
  transcriptionId,
  previous,
  updated,
  persistenceAllowed,
  lease,
}: {
  transcriptionId: string;
  previous: Transcription;
  updated: Transcription;
  persistenceAllowed: boolean;
  lease: LocalDataWriteLease;
}): Promise<void> => {
  if (!persistenceAllowed) return;
  try {
    const persisted = await getTranscriptionRepo().updateTranscription(
      updated,
      lease,
    );
    produceAppState((draft) => {
      draft.transcriptionById[transcriptionId] = persisted;
    }, lease);
  } catch (error) {
    // A rejected transcript IPC can itself have committed; this rollback is
    // only a local display fallback and does not prove the persisted outcome.
    produceAppState((draft) => {
      draft.transcriptionById[transcriptionId] = previous;
    }, lease);
    // Native/transport errors can contain the transcript itself. The generic
    // event is useful without copying private content into persistent logs.
    getLogger().error("Could not confirm corrected transcript.");
    throw new UnconfirmedTranscriptSaveError(error);
  }
};

const learnCorrectedTerms = async ({
  glossaryPersistenceAllowed,
  previous,
  normalized,
  lease,
}: {
  glossaryPersistenceAllowed: boolean;
  previous: Transcription;
  normalized: string;
  lease: LocalDataWriteLease;
}): Promise<SaveCorrectedTranscriptResult> => {
  if (!isAutoLearnEnabled()) return NO_LEARNED_TERMS;
  if (!glossaryPersistenceAllowed) return SUPPRESSED_LEARNED_TERMS;
  try {
    const result = await learnTermsFromCorrection(
      previous.transcript,
      normalized,
      lease,
    );
    return { ...result, dictionarySuppressed: false };
  } catch {
    // The transcript was already confirmed. Never roll it back in memory or
    // describe the entire save as failed because a later dictionary step
    // threw. It may have written terms before rejecting, so its count is
    // unknown and the user must be warned rather than invited to retry.
    // Errors from glossary writes may contain learned words.
    getLogger().error("Could not confirm transcript auto-learn.");
    return UNCONFIRMED_LEARNED_TERMS;
  }
};

/**
 * Persists a user's manual correction to a transcription's final text and,
 * when auto-learn is enabled, adds only corrected tokens beginning with an
 * uppercase letter as proper-noun-like glossary terms.
 */
export const saveCorrectedTranscript = async ({
  transcriptionId,
  correctedText,
}: {
  transcriptionId: string;
  correctedText: string;
}): Promise<SaveCorrectedTranscriptResult> => {
  const normalized = correctedText.trim();
  if (!normalized) {
    throw new Error(
      getIntl().formatMessage({
        defaultMessage: "Transcript cannot be empty.",
      }),
    );
  }

  return withLocalDataWrite(async (lease) => {
    const previous = requireTranscription(transcriptionId);
    // The person supplied the text this recording was waiting for, so it is no
    // longer a pending recovery. Leaving the flag set would keep offering a
    // retry over a transcript that already exists.
    const updated: Transcription = {
      ...previous,
      transcript: normalized,
      recoveryPending: null,
    };

    produceAppState((draft) => {
      draft.transcriptionById[transcriptionId] = updated;
    }, lease);

    // Use one privacy decision for both writes. Reading it after an await could
    // let the transcript and glossary disagree if the mode changed in between.
    const persistenceAllowed = isPersistenceAllowed();
    await confirmCorrectedTranscript({
      transcriptionId,
      previous,
      updated,
      persistenceAllowed,
      lease,
    });

    // The transcript may have taken time to confirm. Recheck privacy at the
    // second write's effect so turning incognito on while that save is in
    // flight cannot make its correction eligible for later glossary storage.
    // Keep the original decision too: work begun in a private/ephemeral
    // session must not become persistable merely because the mode changed off.
    // Learned proper nouns contain text from the correction itself, so the
    // glossary follows the same persistence decision as the history row.
    return learnCorrectedTerms({
      glossaryPersistenceAllowed: persistenceAllowed && isPersistenceAllowed(),
      previous,
      normalized,
      lease,
    });
  });
};

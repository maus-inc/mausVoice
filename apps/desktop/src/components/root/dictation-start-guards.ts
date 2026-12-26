import type { AppState } from "../../state/app.state";
import type {
  ApiTranscriptionPrefs,
  TranscriptionPrefs,
} from "../../types/transcription-prefs.types";
import { getMyPrimaryDictationLanguage } from "../../utils/user.utils";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
} from "../../utils/local-data-write-gate";

export const resolveDictationLanguage = (
  requested: string | null | undefined,
  state: AppState,
): string => requested || getMyPrimaryDictationLanguage(state);

export const getSessionProvider = (
  prefs: TranscriptionPrefs,
): ApiTranscriptionPrefs["provider"] | null =>
  prefs.mode === "api" ? prefs.provider : null;

/**
 * Style loading and provider warmup are async, so a start can be replaced,
 * wiped or superseded while it runs. The caller stops when this is false.
 */
const isStartStillValidAfterStyleLoad = (
  styleReady: boolean,
  attempt: number,
  currentAttempt: number,
  clearGeneration: number,
): boolean =>
  styleReady &&
  currentAttempt === attempt &&
  !isLocalDataClearRequested() &&
  clearGeneration === getLocalDataClearGeneration();

/**
 * A resolved language belongs to the start that asked for it only while that
 * start still owns the surface. Reading the layout is an await, and an abort, a
 * clear of local data or the next start can all land inside it.
 *
 * Returns false when the language must be dropped. The take claim is given back
 * only while the operation is still this start's: a newer start owns the claim
 * by then and must keep it, or the recording it is opening would be refused.
 */
export const claimResolvedLanguage = (
  resolvedLanguage: string,
  {
    attempt,
    currentAttempt,
    survivedNoClear,
  }: { attempt: number; currentAttempt: number; survivedNoClear: boolean },
  accept: (language: string) => void,
  releaseTake: () => void,
): boolean => {
  if (attempt === currentAttempt && survivedNoClear) {
    accept(resolvedLanguage);
    return true;
  }
  if (attempt === currentAttempt) releaseTake();
  return false;
};

/**
 * Style loading is async too, so the same start can lose the surface while it
 * runs. Returns false when the caller must stop. The claim is invalidated only
 * while the operation is still this start's: a newer start owns the next
 * operation, and invalidating here would unblock it mid-take.
 */
export const settleStyleLoadStart = (
  styleReady: boolean,
  attempt: number,
  currentAttempt: number,
  clearGeneration: number,
  invalidate: () => void,
): boolean => {
  const valid = isStartStillValidAfterStyleLoad(
    styleReady,
    attempt,
    currentAttempt,
    clearGeneration,
  );
  if (!valid && attempt === currentAttempt) invalidate();
  return valid;
};

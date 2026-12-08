import { showErrorSnackbar } from "../actions/app.actions";
import { getIntl } from "../i18n/intl";
import type { AppState } from "../state/app.state";
import { getAppState } from "../store";
import { getEffectiveStylingMode } from "./feature.utils";
import {
  beginHotkeySyncFailureNotice,
  hotkeySyncSuccessRevision,
} from "./hotkey-sync-episode";
import { getIsDictationUnlocked } from "./user.utils";

// Binding order matters because the bridge takes the first eligible chord.
export const hotkeyGrabFingerprint = (state: AppState): string =>
  JSON.stringify([
    state.hotkeyStrategy,
    state.settings.hotkeysStatus,
    state.voquillMigration.retrying,
    state.activeRecordingMode,
    getIsDictationUnlocked(state),
    getEffectiveStylingMode(state),
    Object.values(state.hotkeyById).map((hotkey) => [
      hotkey.actionName,
      hotkey.keys,
    ]),
  ]);

/** A later publication, even with identical chords, owns its own result. */
export const captureHotkeyGrabIdentity = (): (() => boolean) => {
  const state = getAppState();
  const hotkeys = state.hotkeyById;
  const ids = state.settings.hotkeyIds;
  const fingerprint = hotkeyGrabFingerprint(state);
  return () => {
    const current = getAppState();
    return (
      current.hotkeyById === hotkeys &&
      current.settings.hotkeyIds === ids &&
      hotkeyGrabFingerprint(current) === fingerprint
    );
  };
};

/** Capture again when the native queue starts, after any earlier success. */
export const createHotkeySyncAttempt = (generation: number) => {
  let successRevision = hotkeySyncSuccessRevision(generation);
  let sameSnapshot = () => true;
  const capture = () => {
    successRevision = hotkeySyncSuccessRevision(generation);
    sameSnapshot = captureHotkeyGrabIdentity();
  };
  return {
    capture,
    successRevision: () => successRevision,
    isCurrent: () =>
      sameSnapshot() &&
      hotkeySyncSuccessRevision(generation) === successRevision,
  };
};

/** Share one failure episode between load-triggered and subscriber syncs. */
export const reportAutomaticHotkeySyncFailure = (
  generation: number,
  error: unknown,
): void => {
  console.warn("Failed to synchronize hotkeys", error);
  if (!beginHotkeySyncFailureNotice(generation)) return;
  showErrorSnackbar(
    getIntl().formatMessage({
      defaultMessage:
        "Could not activate the current hotkey. Please try again.",
    }),
  );
};

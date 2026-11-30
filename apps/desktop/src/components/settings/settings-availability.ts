import { useMemo } from "react";
import { useAppStore } from "../../store";
import { shouldEnableDictationLimit } from "../../utils/dictation-limit.utils";
import { getEffectiveStylingMode } from "../../utils/feature.utils";
import {
  disclosureIsVisible,
  getTranscriptionAudioDisclosure,
} from "../../utils/transcription-privacy.utils";
import {
  getHasEmailProvider,
  getIsLoggedIn,
  getMyUserPreferences,
  getTranscriptionPrefs,
} from "../../utils/user.utils";
import { globalKeyStreamIsLive } from "../../utils/keyboard.utils";
import { getPlatform } from "../../utils/platform.utils";
import {
  isLocalOnlyPostProcessing,
  isPostProcessingOff,
} from "../../utils/post-processing.utils";
import { isPillPlacementAvailable } from "./PillPlacementSetting";
import type { SettingAvailability } from "../../utils/settings-registry";

/**
 * One snapshot of which rows the current platform, provider and preferences
 * make renderable.
 *
 * Rendering and search exclude unknown rows. Deep links retain an unknown
 * target while its provider data loads, then focus it if it becomes available.
 * This snapshot is shared across the separate settings routes.
 */
const isVoquillMigrationDetected = (
  report: { legacyDetected: boolean; status: string } | null,
): boolean => Boolean(report?.legacyDetected && report.status !== "not_needed");

export const useSettingsAvailability = (): SettingAvailability => {
  const platform = getPlatform();
  const snapshot = useAppStore((state) => {
    const preferences = getMyUserPreferences(state);
    const transcriptionPrefs = getTranscriptionPrefs(state);
    const loggedIn = getIsLoggedIn(state);
    return {
      dictationLimitEnabled: shouldEnableDictationLimit(
        transcriptionPrefs.mode,
      ),
      stylingMode: getEffectiveStylingMode(state),
      postProcessingOff: isPostProcessingOff(state),
      postProcessingLocal: isLocalOnlyPostProcessing(state),
      incognitoModeEnabled: preferences?.incognitoModeEnabled ?? false,
      transcriptionProvider:
        transcriptionPrefs.mode === "api" ? transcriptionPrefs.provider : null,
      audioDisclosureVisible: disclosureIsVisible(
        getTranscriptionAudioDisclosure(state),
      ),
      supportsCorrectionWatch: platform === "macos" || platform === "windows",
      isWindows: platform === "windows",
      pillPlacementAvailable: isPillPlacementAvailable(),
      // Unknown until the native side reports its strategy. The row needs a
      // global key stream, and the listener is the only source that publishes
      // one while another application has focus. A Wayland session runs the
      // compositor bridge instead, where a modifier-only double tap cannot be
      // registered as a chord, so the row stays hidden there rather than
      // offering a choice that does nothing. A listener that has not started,
      // has failed, or is stopped, such as a revoked accessibility permission,
      // cannot see a tap either, so the row follows the listener's own health
      // rather than the strategy alone.
      //
      // Health is asked through `globalKeyStreamIsLive`, the same predicate the
      // detector uses. `connected` and `fallback_starting` count as live
      // because the listener is already publishing snapshots in both; Windows
      // passes through them after every connect, wake, unlock and elevation
      // relaunch, and hiding the row for those windows is what made the gesture
      // look absent on Windows.
      locateGestureAvailable:
        state.hotkeyStrategy === null
          ? undefined
          : globalKeyStreamIsLive(
              state.hotkeyStrategy,
              state.keyboardListenerHealth,
            ),
      changePassword: loggedIn && getHasEmailProvider(state),
      signOut: loggedIn,
      deleteAccount: loggedIn,
      // Provider-dependent availability remains unknown until the list loads.
      apiKeysKnown: state.settings.apiKeysStatus === "success",
      voquillMigrationKnown: state.voquillMigration.status === "success",
      voquillMigrationDetected: isVoquillMigrationDetected(
        state.voquillMigration.report,
      ),
    };
  });

  const {
    dictationLimitEnabled,
    stylingMode,
    postProcessingOff,
    postProcessingLocal,
    incognitoModeEnabled,
    transcriptionProvider,
    audioDisclosureVisible,
    supportsCorrectionWatch,
    isWindows,
    pillPlacementAvailable,
    locateGestureAvailable,
    changePassword,
    signOut,
    deleteAccount,
    apiKeysKnown,
    voquillMigrationKnown,
    voquillMigrationDetected,
  } = snapshot;

  return useMemo(
    () => ({
      // The two flags that read the key list stay absent until it loads. An
      // absent key means "unknown", which `isSettingAvailable` reads as
      // available, so a `?setting=` deep link that arrives before the list does
      // still resolves: reading a not-yet-loaded source as `false` threw the
      // link away and landed the person on another page. The flags that read
      // the platform, the user record or the preferences are settled by the
      // time any surface renders — including this one, which reads the
      // transcription mode and nothing the key list has to say. Waiting for the
      // list here would hide the limit whenever that request failed, which is a
      // permanent hiding of a control that never depended on it.
      dictation_limit: dictationLimitEnabled,
      automatic_style_loading: stylingMode === "manual",
      // Hidden, not disabled. The preference decides whether a short dictation
      // skips the provider call; with post-processing off there is no provider
      // call to skip, because local styling is the only thing that can run.
      // Keeping a switch on screen for a choice that no longer exists was what
      // made the off state read as a partial setting rather than as one.
      fast_styling_for_short_dictations:
        !postProcessingOff && !postProcessingLocal,
      include_incognito_in_stats: incognitoModeEnabled,
      learn_from_corrections: supportsCorrectionWatch,
      always_run_as_administrator: isWindows,
      pill_placement: pillPlacementAvailable,
      show_pill_position_with_modifier_double_tap: locateGestureAvailable,
      elevenlabs_keyterms: apiKeysKnown
        ? transcriptionProvider === "elevenlabs"
        : undefined,
      where_your_dictation_audio_goes: apiKeysKnown
        ? audioDisclosureVisible
        : undefined,
      change_password: changePassword,
      sign_out: signOut,
      delete_account: deleteAccount,
      voquill_migration: voquillMigrationKnown
        ? voquillMigrationDetected
        : undefined,
    }),
    [
      dictationLimitEnabled,
      stylingMode,
      postProcessingOff,
      postProcessingLocal,
      incognitoModeEnabled,
      supportsCorrectionWatch,
      isWindows,
      pillPlacementAvailable,
      locateGestureAvailable,
      transcriptionProvider,
      audioDisclosureVisible,
      changePassword,
      signOut,
      deleteAccount,
      apiKeysKnown,
      voquillMigrationKnown,
      voquillMigrationDetected,
    ],
  );
};

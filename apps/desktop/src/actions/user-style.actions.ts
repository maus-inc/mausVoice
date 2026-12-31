import {
  type LocalDataWriteLease,
  withRequiredLocalDataWriteSync,
} from "../utils/local-data-write-gate";
import { Nullable, StylingMode, User } from "@maus-inc/types";
import { getIntl } from "../i18n";
import type { AppState } from "../state/app.state";
import { getAppState, produceAppState } from "../store";
import { getMyEffectiveUserId, getMyUser } from "../utils/user.utils";
import {
  getActiveManualToneIds,
  getManuallySelectedToneId,
  getSortedToneIds,
} from "../utils/tone.utils";
import { setLocalStorageValue } from "./local-storage.actions";
import { updateUser } from "./user-actions-core";

/** Where the live manual selection came from. */
export type ManualStyleSource =
  /** The person chose it: a chevron, an arrow, a shortcut, or the editor. */
  | "explicit"
  /** The focused app's remembered style was loaded for this recording. */
  | "adopted"
  /** The person's own choice was put back after an app replaced it. */
  | "restored";

/**
 * Write the manual selection and its provenance in one state transition.
 *
 * The provenance is what stops a recording start from replacing a style the
 * person just picked with the style an app remembers from an earlier take. Both
 * values move together, so no reader can see one without the other.
 */
export const selectManualStyleNow = (
  toneId: string | null,
  source: ManualStyleSource,
  lease?: LocalDataWriteLease,
): void => {
  produceAppState((draft) => {
    const user = getMyUser(draft);
    if (!user) return;
    const storedLive = user.selectedToneId ?? null;
    const previousAdopted = draft.local.adoptedManualStyleToneId;
    const marker = draft.local.explicitManualStyleToneId;
    // A marker that already stopped naming the live selection protects nothing.
    // The live selection is the stored value, the value an adoption put there, or,
    // when nothing is stored, the style the resolver falls back to. That fallback is
    // what the pill shows, so a failed save that left `selectedToneId` null must not
    // read as the choice going stale.
    const markerNamesLiveSelection =
      marker !== null &&
      (marker === storedLive ||
        (previousAdopted !== null && storedLive === previousAdopted) ||
        (storedLive === null && marker === getManuallySelectedToneId(draft)));
    user.selectedToneId = toneId;
    if (source === "explicit") {
      markExplicitManualStyleChoice(draft, getMyEffectiveUserId(draft), toneId);
      return;
    }
    // An app replacing the live selection says nothing about the person's
    // choice elsewhere, so a marker that still names the live selection and its
    // per-app protection stay. Only the provenance of the selection moves.
    if (!markerNamesLiveSelection) clearExplicitManualStyleMarker(draft);
    draft.local.adoptedManualStyleToneId = source === "adopted" ? toneId : null;
  }, lease);
};

const clearExplicitManualStyleMarker = (draft: AppState): void => {
  draft.local.explicitManualStyleToneId = null;
  draft.local.explicitManualStyleUserId = null;
  draft.local.explicitManualStyleSatisfiedAppTargetIds = [];
  // Provenance only means something next to the choice it belongs to.
  draft.local.adoptedManualStyleToneId = null;
};

const markExplicitManualStyleChoice = (
  draft: AppState,
  userId: string,
  toneId: string | null,
): void => {
  draft.local.explicitManualStyleToneId = toneId;
  draft.local.explicitManualStyleUserId = userId;
  draft.local.explicitManualStyleChoiceVersion += 1;
  draft.local.explicitManualStyleSatisfiedAppTargetIds = [];
  draft.local.adoptedManualStyleToneId = null;
};

const addSatisfiedAppTarget = (draft: AppState, appTargetId: string): void => {
  const ids = draft.local.explicitManualStyleSatisfiedAppTargetIds;
  if (!ids.includes(appTargetId)) ids.push(appTargetId);
};

/** The version of the current explicit choice, read before a write starts. */
export const getExplicitManualStyleChoiceVersion = (): number =>
  getAppState().local.explicitManualStyleChoiceVersion;

/** The marker no longer names the live selection, so drop it entirely. */
export const clearExplicitManualStyleChoice = (): void => {
  produceAppState((draft) => {
    clearExplicitManualStyleMarker(draft);
  });
};

/**
 * This app's remembered style now answers the choice, so stop protecting the
 * choice here. Other apps keep theirs, because an assignment to one app says
 * nothing about what the person chose for the rest.
 */
export const markExplicitManualStyleSatisfiedForApp = (
  appTargetId: string,
): void => {
  produceAppState((draft) => {
    addSatisfiedAppTarget(draft, appTargetId);
  });
};

/**
 * Mark one app satisfied only while no choice was made since `version` was read.
 *
 * A write that finishes after the person picked again must leave that newer
 * choice protecting every app, including a repeat pick of the same style, which
 * comparing style ids cannot tell apart from the choice the write started for.
 */
export const markExplicitManualStyleSatisfiedForAppIfVersion = (
  version: number,
  appTargetId: string,
): void => {
  produceAppState((draft) => {
    if (draft.local.explicitManualStyleChoiceVersion === version) {
      addSatisfiedAppTarget(draft, appTargetId);
    }
  });
};

const activateToneInUser = (user: User, toneId: string): void => {
  const currentIds = user.activeToneIds ?? [];
  if (!currentIds.includes(toneId)) {
    user.activeToneIds = [toneId, ...currentIds];
  }
  user.selectedToneId = toneId;
};

export const setStylingMode = async (
  mode: Nullable<StylingMode>,
): Promise<void> => {
  const intl = getIntl();
  await updateUser(
    (user) => {
      user.stylingMode = mode;
    },
    intl.formatMessage({
      defaultMessage: "Unable to set styling mode. User not found.",
    }),
    intl.formatMessage({
      defaultMessage:
        "Failed to save styling mode preference. Please try again.",
    }),
  );
};

/** Apply the user's toggle intent when it reaches the shared user queue. */
export const toggleActiveTone = (toneId: string): Promise<void> => {
  const intl = getIntl();
  return updateUser(
    (user) => {
      const state = getAppState();
      if (!state.toneById[toneId]) return;
      const active = new Set(getActiveManualToneIds(state));
      if (active.has(toneId)) {
        if (active.size <= 1) return;
        active.delete(toneId);
      } else {
        active.add(toneId);
      }
      user.activeToneIds = getSortedToneIds(state).filter((id) =>
        active.has(id),
      );
    },
    intl.formatMessage({
      defaultMessage: "Unable to update active styles. User not found.",
    }),
    intl.formatMessage({
      defaultMessage: "Failed to update active styles. Please try again.",
    }),
  );
};

export const setSelectedToneId = async (
  toneId: string | null,
  lease?: LocalDataWriteLease,
  source: ManualStyleSource = "explicit",
): Promise<void> => {
  selectManualStyleNow(toneId, source, lease);
  const intl = getIntl();
  try {
    await updateUser(
      (user) => {
        user.selectedToneId = toneId;
      },
      intl.formatMessage({
        defaultMessage: "Unable to select style. User not found.",
      }),
      intl.formatMessage({
        defaultMessage: "Failed to select style. Please try again.",
      }),
      lease,
    );
  } catch (error) {
    // A failed write puts the stored selection back, and the transition that
    // set it aside dropped the provenance that explained the divergence. Left
    // that way the marker reads as stale on the next start, which drops a
    // choice the person already saved. Keep it protected, and retriable.
    if (source !== "explicit") restoreAdoptedProvenanceAfterFailedWrite();
    throw error;
  }
  setLocalStorageValue("mausvoice:checklist-writing-style", true, lease);
};

/**
 * Record why the live selection stopped naming the person's choice, after a
 * write that re-applied that choice failed and the stored selection came back.
 *
 * Only a marker that survived the transition but no longer names the live
 * selection needs this. A marker the transition dropped said the choice was
 * superseded, and a selection that still names it needs no explanation. The
 * provenance must describe the restored selection, never the value that failed
 * to save, or the next start reads the marker as stale and clears it.
 */
const restoreAdoptedProvenanceAfterFailedWrite = (): void => {
  produceAppState((draft) => {
    const marker = draft.local.explicitManualStyleToneId;
    const live = getManuallySelectedToneId(draft);
    if (marker === null || marker === live) return;
    draft.local.adoptedManualStyleToneId = live;
  });
};

export const activateAndSelectTone = async (
  toneId: string,
  lease?: LocalDataWriteLease,
): Promise<void> => {
  produceAppState((draft) => {
    const user = getMyUser(draft);
    if (!user) return;
    activateToneInUser(user, toneId);
    markExplicitManualStyleChoice(draft, getMyEffectiveUserId(draft), toneId);
  }, lease);
  const intl = getIntl();
  await updateUser(
    (user) => {
      activateToneInUser(user, toneId);
    },
    intl.formatMessage({
      defaultMessage: "Unable to activate style. User not found.",
    }),
    intl.formatMessage({
      defaultMessage: "Failed to activate style. Please try again.",
    }),
    lease,
  );
};

export const deselectActiveTone = async (
  toneId: string,
  lease?: LocalDataWriteLease,
): Promise<void> => {
  const intl = getIntl();
  await updateUser(
    (user) => {
      const current = user.activeToneIds ?? [];
      user.activeToneIds = current.filter((id) => id !== toneId);
    },
    intl.formatMessage({
      defaultMessage: "Unable to deselect style. User not found.",
    }),
    intl.formatMessage({
      defaultMessage: "Failed to deselect style. Please try again.",
    }),
    lease,
  );
};

/**
 * Store or clear the profile photo for the current user.
 *
 * Local state only, guarded by the local-data write gate so an edit attempted
 * while local data is clearing rejects instead of mutating memory without
 * persisting. Passing null removes the photo.
 */
export const setMyProfileImage = (dataUrl: Nullable<string>): void => {
  withRequiredLocalDataWriteSync((lease) => {
    const userId = getMyEffectiveUserId(getAppState());
    produceAppState((draft) => {
      if (dataUrl) {
        draft.local.profileImageByUserId[userId] = dataUrl;
      } else {
        // `delete` is the idiomatic Immer draft operation and matches the rest
        // of the codebase. DeepSource JS-0320 flags the dynamic key, but the
        // removal is intentional and the key is a user id this app generated.
        delete draft.local.profileImageByUserId[userId]; // skipcq: JS-0320
      }
    }, lease);
  });
};

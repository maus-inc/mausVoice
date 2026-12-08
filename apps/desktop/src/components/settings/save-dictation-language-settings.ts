import type { Hotkey } from "@maus-inc/types";
import { loadTones } from "../../actions/tone.actions";
import { setPreferredLanguage } from "../../actions/user.actions";
import { getHotkeyRepo } from "../../repos";
import { getAppState, produceAppState } from "../../store";
import { createId } from "../../utils/id.utils";
import { createLoadedHotkeySyncScope } from "../../utils/hotkey-sync-readiness";
import {
  enqueueHotkeyWrite,
  hasNewerOptimisticHotkeyWrite,
  rebaseShortcutBaselines,
  setOnboardingSavedHotkey,
  snapshotOptimisticHotkeyRevision,
} from "../../utils/hotkey-write-queue";
import {
  ADDITIONAL_LANGUAGE_HOTKEY_PREFIX,
  DICTATE_HOTKEY,
  getAdditionalLanguageActionName,
  getDictationPrimaryRowId,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import type { LocalDataWriteLease } from "../../utils/local-data-write-gate";
import { withLocalDataWrite } from "../../utils/local-data-write-gate";
import { applyReplacedHotkeys } from "../../utils/style-hotkey";

type LanguageRow = { language: string; hotkeyKeys: string[] };

/** The database commit succeeded, but activating it in native code failed. */
export class DictationHotkeyActivationError extends Error {
  constructor(
    readonly committedHotkeys: Hotkey[],
    cause: unknown,
  ) {
    super("Failed to activate the saved dictation shortcuts.", { cause });
    this.name = "DictationHotkeyActivationError";
  }
}

/** A row of the dictation group: the primary `dictate` shortcut, an extra
 * `dictate` row the shortcuts dialog added, or an additional language. */
const isDictationGroupRow = (hotkey: Hotkey): boolean =>
  hotkey.actionName === DICTATE_HOTKEY ||
  hotkey.actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX);

const byId = (left: Hotkey, right: Hotkey): number =>
  left.id.localeCompare(right.id);

/** Publish the committed group without undoing later optimistic edits or
 * resurrecting later deletions, including other kept dictate bindings. Check
 * each row's revision: a change to one row must not hide a queued save to a
 * different row, even when the store order differs from database id order. */
const publishReplacedDictationHotkeys = (
  saved: Hotkey[],
  removedIds: string[],
  revision: number,
  lease: LocalDataWriteLease | undefined,
): void => {
  const hasNewerEdit = (id: string) =>
    hasNewerOptimisticHotkeyWrite(id, revision);
  produceAppState((draft) => {
    applyReplacedHotkeys(
      draft,
      removedIds.filter((id) => !hasNewerEdit(id)),
      saved.filter((item) => !hasNewerEdit(item.id)),
    );
  }, lease);
};

/** The language preference, primary hotkey and additional group are separate
 * writes. Publish only committed changes and synchronize them even on a later
 * failure; keep the dialog's draft available for retry.
 *
 * The dictation group is written in one transaction: the primary `dictate` row,
 * the language rows the dialog edited and every other `dictate` row the
 * shortcuts dialog owns. Saving a language change therefore cannot delete a
 * second dictation shortcut the language dialog never displayed, and cannot
 * leave the primary saved while the group failed.
 *
 * The transaction runs on the shared hotkey write queue. Later editors publish
 * optimistically while it waits, so the store snapshot and the optimistic
 * revisions are captured before enqueuing and the publish refuses to replace
 * any row that moved on without it. */
export const saveDictationLanguageSettings = async (
  rows: LanguageRow[],
  currentLanguage: string,
  initialLanguage = currentLanguage,
  /** The group the dialog's rows were drafted from, read when it opened. */
  snapshot?: Hotkey[],
  /** An explicit edit must join the user queue even if the live value matches. */
  writePrimaryLanguage = false,
): Promise<void> => {
  const [primary, ...additional] = rows;
  if (!primary) throw new Error("A primary dictation language is required.");

  const beforeAdditional = Object.values(getAppState().hotkeyById).filter(
    (item) => item.actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX),
  );
  const optimisticRevision = snapshotOptimisticHotkeyRevision();
  const syncScope = createLoadedHotkeySyncScope();

  const saved = await withLocalDataWrite((lease) =>
    enqueueHotkeyWrite(async () => {
      if (writePrimaryLanguage || primary.language !== currentLanguage) {
        await setPreferredLanguage(primary.language, lease, {
          showErrorToast: false,
        });
      }
      // A previous attempt may have saved the language before tone loading or a
      // later step failed. Retrying must refresh tones even if the store now
      // already reflects the requested language.
      if (
        writePrimaryLanguage ||
        primary.language !== currentLanguage ||
        primary.language !== initialLanguage
      ) {
        await loadTones();
      }

      const repo = getHotkeyRepo();
      // The conflict check must assert the group the dialog's rows were
      // drafted from. Rereading it here would accept keys written after the
      // draft was taken and silently overwrite them; a shortcut added in
      // another dialog between opening and saving is reported instead.
      // The fresh read below still drives id reuse and untouched rows.
      const group = (await repo.listHotkeys())
        .filter(isDictationGroupRow)
        .sort(byId);
      const expectedGroup = snapshot
        ? snapshot.filter(isDictationGroupRow).sort(byId)
        : group;
      const primaryRowId = getDictationPrimaryRowId(group);
      const existingPrimary = group.find(
        (hotkey) => hotkey.id === primaryRowId,
      );
      const primaryHotkey: Hotkey = {
        id: existingPrimary?.id ?? createId(),
        actionName: DICTATE_HOTKEY,
        keys: primary.hotkeyKeys,
      };
      const untouchedDictationRows = group.filter(
        (hotkey) =>
          hotkey.actionName === DICTATE_HOTKEY &&
          hotkey.id !== primaryHotkey.id,
      );
      // Reuse the ids the store held when this write was queued: queued edits
      // and deletes still refer to them after the group is replaced.
      const availableIds = [...beforeAdditional];
      const languageRows: Hotkey[] = additional.map((row) => {
        const actionName = getAdditionalLanguageActionName(row.language);
        const index = availableIds.findIndex(
          (item) => item.actionName === actionName,
        );
        const existing =
          index < 0 ? undefined : availableIds.splice(index, 1)[0];
        return {
          id: existing?.id ?? createId(),
          actionName,
          keys: row.hotkeyKeys,
        };
      });
      const saved = [
        primaryHotkey,
        ...languageRows,
        ...untouchedDictationRows,
      ].sort(byId);

      const replacedIds = group.map((hotkey) => hotkey.id);
      await repo.replaceDictationLanguageHotkeys(
        primaryHotkey,
        [...languageRows, ...untouchedDictationRows],
        expectedGroup,
        lease,
      );
      // The transaction is now the last durable write for every row it
      // replaced. An edit queued behind it must roll back to these values on
      // failure, not to what the rows held before the replacement landed.
      rebaseShortcutBaselines(saved, replacedIds);
      setOnboardingSavedHotkey(primaryHotkey.id, primaryHotkey);

      publishReplacedDictationHotkeys(
        saved,
        replacedIds,
        optimisticRevision,
        lease,
      );
      return saved;
    }),
  );

  // Activation is ordered by the native queue, not the durable-write queue.
  // A hung compositor must not retain the completed transaction's clear lease.
  try {
    const activated = await syncHotkeyCombosToNative(
      syncScope.shouldSync,
      syncScope.canContinueLoaded,
    );
    if (!activated && syncScope.hasAuthority()) {
      throw new Error(
        "Shortcut activation was deferred while shortcuts reloaded.",
      );
    }
  } catch (error) {
    if (syncScope.hasAuthority()) {
      throw new DictationHotkeyActivationError(saved, error);
    }
  }
};

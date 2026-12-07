import { Ban, Plus, RotateCcw, X } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  IconButton,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import type { Hotkey } from "@maus-inc/types";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useAppStore } from "../../store";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { shortcutRetryButtonSx } from "../common/shortcut-retry.styles";
import { ShortcutLoadStatus } from "../common/ShortcutLoadStatus";
import type { AppState } from "../../state/app.state";
import { getDefaultHotkeyCombosForAction } from "../../utils/keyboard.utils";
import { createId } from "../../utils/id.utils";
import { logOnRejection } from "../../utils/promise.utils";
import { HotKey } from "../common/HotKey";
import { useHotkeyPersistence } from "./hotkey-persistence";
import { settingDisabledGlyphProps } from "./setting-row-chassis";
import { useHotkeyConflictLabels } from "./shortcut-row-conflicts";
import { ShortcutConflictWarning } from "./ShortcutConflictWarning";

export type HotkeySettingProps = {
  title: ReactNode;
  description: ReactNode;
  actionName: string;
  buttonSize?: "small" | "medium";
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  /** For surfaces without their own shortcut-load gate. */
  requireLoaded?: boolean;
};

const areCombosEqual = (a: string[], b: string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

const HotkeyControlsFooter = ({
  hasEnabledToggle,
  hotkeysCount,
  defaultCombos,
  buttonLabel,
  buttonSize,
  onAdd,
}: {
  hasEnabledToggle: boolean;
  hotkeysCount: number;
  defaultCombos: string[][];
  buttonLabel: ReactNode;
  buttonSize: "small" | "medium";
  onAdd: () => void;
}) => {
  const canAdd =
    !hasEnabledToggle && (hotkeysCount > 0 || defaultCombos.length > 0);
  if (!canAdd) return null;
  return (
    <Button
      variant="text"
      startIcon={<Plus size={18} strokeWidth={1.9} />}
      size={buttonSize}
      sx={{ py: 0.5 }}
      onClick={onAdd}
    >
      <Typography variant="body2" sx={{ fontWeight: 500 }}>
        {buttonLabel}
      </Typography>
    </Button>
  );
};

const PrimaryHotkeyActions = ({
  hasEnabledToggle,
  primaryHotkey,
  defaultCombos,
  isPrimaryUsingDefault,
  intl,
  onDisable,
  onDeleteHotkey,
  onRevertPrimary,
}: {
  hasEnabledToggle: boolean;
  primaryHotkey: Hotkey | undefined;
  defaultCombos: string[][];
  isPrimaryUsingDefault: boolean;
  intl: ReturnType<typeof useIntl>;
  onDisable: () => void;
  onDeleteHotkey: (id: string) => void;
  onRevertPrimary: () => void;
}) => {
  if (hasEnabledToggle) {
    return (
      <IconButton
        size="small"
        onClick={onDisable}
        aria-label={intl.formatMessage({ defaultMessage: "Disable hotkey" })}
      >
        <Ban {...settingDisabledGlyphProps} size={16} />
      </IconButton>
    );
  }
  const canDelete = Boolean(primaryHotkey) && defaultCombos.length === 0;
  const canRevert =
    Boolean(primaryHotkey) &&
    defaultCombos.length > 0 &&
    !isPrimaryUsingDefault;
  return (
    <>
      {canDelete && primaryHotkey && (
        <IconButton
          size="small"
          aria-label={intl.formatMessage({ defaultMessage: "Delete hotkey" })}
          onClick={() => onDeleteHotkey(primaryHotkey.id)}
        >
          <X {...settingDisabledGlyphProps} size={16} />
        </IconButton>
      )}
      {canRevert && (
        <IconButton
          size="small"
          aria-label={intl.formatMessage({
            defaultMessage: "Revert to default hotkey",
          })}
          onClick={onRevertPrimary}
        >
          <RotateCcw {...settingDisabledGlyphProps} size={16} />
        </IconButton>
      )}
    </>
  );
};

const AdditionalHotkeyList = ({
  hasEnabledToggle,
  additionalHotkeys,
  titleId,
  labelPrefix,
  intl,
  onUpdateHotkey,
  onDeleteHotkey,
}: {
  hasEnabledToggle: boolean;
  additionalHotkeys: Hotkey[];
  titleId: string;
  labelPrefix: string;
  intl: ReturnType<typeof useIntl>;
  onUpdateHotkey: (id: string, keys: string[]) => void;
  onDeleteHotkey: (id: string) => void;
}) => {
  if (hasEnabledToggle) return null;
  return (
    <>
      {additionalHotkeys.map((hotkey, index) => (
        <AdditionalHotkeyRow
          key={hotkey.id}
          hotkey={hotkey}
          index={index}
          titleId={titleId}
          labelPrefix={labelPrefix}
          intl={intl}
          onUpdateHotkey={onUpdateHotkey}
          onDeleteHotkey={onDeleteHotkey}
        />
      ))}
    </>
  );
};

const AdditionalHotkeyRow = ({
  hotkey,
  index,
  titleId,
  labelPrefix,
  intl,
  onUpdateHotkey,
  onDeleteHotkey,
}: {
  hotkey: Hotkey;
  index: number;
  titleId: string;
  labelPrefix: string;
  intl: ReturnType<typeof useIntl>;
  onUpdateHotkey: (id: string, keys: string[]) => void;
  onDeleteHotkey: (id: string) => void;
}) => (
  <Stack
    direction="row"
    spacing={1}
    useFlexGap
    sx={{
      alignItems: "center",
      flexWrap: "wrap",
      maxWidth: "100%",
    }}
  >
    <Typography
      id={`${labelPrefix}-${index}`}
      component="span"
      variant="caption"
      sx={{ color: "text.secondary", flexShrink: 0 }}
    >
      <FormattedMessage
        defaultMessage="Additional shortcut {number}"
        values={{ number: index + 1 }}
      />
    </Typography>
    <HotKey
      ariaLabelledBy={`${titleId} ${labelPrefix}-${index}`}
      value={hotkey.keys}
      onChange={(keys) => onUpdateHotkey(hotkey.id, keys)}
    />
    <IconButton
      size="small"
      aria-label={intl.formatMessage({
        defaultMessage: "Delete hotkey",
      })}
      onClick={() => onDeleteHotkey(hotkey.id)}
    >
      <X {...settingDisabledGlyphProps} size={16} />
    </IconButton>
  </Stack>
);

/** The primary binding: its recorder, the Default mark, and its row actions. */
const PrimaryHotkeyRow = ({
  titleId,
  labelPrefix,
  primaryValue,
  primaryHotkey,
  hasEnabledToggle,
  isPrimaryUsingDefault,
  primaryIsDefault,
  defaultCombos,
  intl,
  onChangePrimary,
  onDeleteHotkey,
  onRevertPrimary,
  onDisable,
}: {
  titleId: string;
  labelPrefix: string;
  primaryValue: string[];
  primaryHotkey: Hotkey | undefined;
  hasEnabledToggle: boolean;
  isPrimaryUsingDefault: boolean;
  primaryIsDefault: boolean;
  defaultCombos: string[][];
  intl: ReturnType<typeof useIntl>;
  onChangePrimary: (keys: string[]) => void;
  onDeleteHotkey: (id: string) => void;
  onRevertPrimary: () => void;
  onDisable: () => void;
}) => (
  <Stack
    direction="row"
    spacing={1}
    useFlexGap
    sx={{
      alignItems: "center",
      flexWrap: "wrap",
      maxWidth: "100%",
    }}
  >
    <span id={`${labelPrefix}-primary`} hidden>
      <FormattedMessage defaultMessage="Primary shortcut" />
    </span>
    <HotKey
      ariaLabelledBy={`${titleId} ${labelPrefix}-primary`}
      value={primaryValue}
      onChange={onChangePrimary}
    />
    {primaryIsDefault && (
      <Typography
        variant="caption"
        sx={{ color: "text.secondary", flexShrink: 0 }}
      >
        <FormattedMessage defaultMessage="Default" />
      </Typography>
    )}
    <PrimaryHotkeyActions
      hasEnabledToggle={hasEnabledToggle}
      primaryHotkey={primaryHotkey}
      defaultCombos={defaultCombos}
      isPrimaryUsingDefault={isPrimaryUsingDefault}
      intl={intl}
      onDisable={onDisable}
      onDeleteHotkey={onDeleteHotkey}
      onRevertPrimary={onRevertPrimary}
    />
  </Stack>
);

const HotkeyControls = ({
  titleId,
  primaryValue,
  primaryHotkey,
  additionalHotkeys,
  hasEnabledToggle,
  isPrimaryUsingDefault,
  primaryIsDefault,
  defaultCombos,
  hotkeysCount,
  buttonLabel,
  buttonSize,
  onChangePrimary,
  onUpdateHotkey,
  onDeleteHotkey,
  onRevertPrimary,
  onDisable,
  onAdd,
}: {
  titleId: string;
  primaryValue: string[];
  primaryHotkey: Hotkey | undefined;
  additionalHotkeys: Hotkey[];
  hasEnabledToggle: boolean;
  isPrimaryUsingDefault: boolean;
  primaryIsDefault: boolean;
  defaultCombos: string[][];
  hotkeysCount: number;
  buttonLabel: ReactNode;
  buttonSize: "small" | "medium";
  onChangePrimary: (keys: string[]) => void;
  onUpdateHotkey: (id: string, keys: string[]) => void;
  onDeleteHotkey: (id: string) => void;
  onRevertPrimary: () => void;
  onDisable: () => void;
  onAdd: () => void;
}) => {
  const intl = useIntl();
  const labelPrefix = useId();
  return (
    <Stack
      spacing={1}
      sx={{
        alignItems: "flex-end",
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      <PrimaryHotkeyRow
        titleId={titleId}
        labelPrefix={labelPrefix}
        primaryValue={primaryValue}
        primaryHotkey={primaryHotkey}
        hasEnabledToggle={hasEnabledToggle}
        isPrimaryUsingDefault={isPrimaryUsingDefault}
        primaryIsDefault={primaryIsDefault}
        defaultCombos={defaultCombos}
        intl={intl}
        onChangePrimary={onChangePrimary}
        onDeleteHotkey={onDeleteHotkey}
        onRevertPrimary={onRevertPrimary}
        onDisable={onDisable}
      />
      <AdditionalHotkeyList
        hasEnabledToggle={hasEnabledToggle}
        additionalHotkeys={additionalHotkeys}
        titleId={titleId}
        labelPrefix={labelPrefix}
        intl={intl}
        onUpdateHotkey={onUpdateHotkey}
        onDeleteHotkey={onDeleteHotkey}
      />
      <HotkeyControlsFooter
        hasEnabledToggle={hasEnabledToggle}
        hotkeysCount={hotkeysCount}
        defaultCombos={defaultCombos}
        buttonLabel={buttonLabel}
        buttonSize={buttonSize}
        onAdd={onAdd}
      />
    </Stack>
  );
};

/**
 * Which binding leads the row, and whether it is the platform default.
 *
 * With no saved binding the platform default stands in as the primary value;
 * a saved binding that equals a default is marked the same way, so the row
 * reads "Default" in both cases and the revert action only offers itself when
 * there is something to revert from.
 */
const primaryRowValue = (
  primaryHotkey: Hotkey | undefined,
  defaultCombos: string[][],
): string[] => (primaryHotkey ? primaryHotkey.keys : (defaultCombos[0] ?? []));

/** Whether a saved binding is one of the action's platform defaults. */
const matchesAnyDefault = (
  keys: string[],
  defaultCombos: string[][],
): boolean => defaultCombos.some((combo) => areCombosEqual(combo, keys));

const derivePrimaryBinding = (hotkeys: Hotkey[], defaultCombos: string[][]) => {
  const [primaryHotkey, ...additionalHotkeys] = hotkeys;
  const primaryValue = primaryRowValue(primaryHotkey, defaultCombos);
  const isPrimaryUsingDefault = primaryHotkey
    ? matchesAnyDefault(primaryHotkey.keys, defaultCombos)
    : false;
  // With nothing saved the row shows the platform default, so it reads as the
  // default only when there is one to show.
  const primaryIsDefault = primaryHotkey
    ? isPrimaryUsingDefault
    : defaultCombos.length > 0;
  return {
    primaryHotkey,
    additionalHotkeys,
    primaryValue,
    isPrimaryUsingDefault,
    primaryIsDefault,
  };
};

/** The add-binding affordance reads "Set hotkey" until a binding exists. */
const addBindingLabel = (
  hotkeysCount: number,
  defaultCombosCount: number,
): ReactNode =>
  hotkeysCount === 0 && defaultCombosCount === 0 ? (
    <FormattedMessage defaultMessage="Set hotkey" />
  ) : (
    <FormattedMessage defaultMessage="Add another" />
  );

const ShortcutSettingStatus = ({
  shortcutsReady,
  hotkeysStatus,
  activationFailed,
  isActivating,
  retryActivation,
}: {
  shortcutsReady: boolean;
  hotkeysStatus: AppState["settings"]["hotkeysStatus"];
  activationFailed: boolean;
  isActivating: boolean;
  retryActivation: () => Promise<void>;
}) => {
  if (!shortcutsReady) return <ShortcutLoadStatus status={hotkeysStatus} />;
  if (!activationFailed) return null;
  return (
    <Alert
      severity="warning"
      sx={{ flexBasis: "100%", flexWrap: "wrap" }}
      action={
        <Button
          size="small"
          sx={shortcutRetryButtonSx}
          disabled={isActivating}
          onClick={() => void retryActivation()}
        >
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      }
    >
      <FormattedMessage defaultMessage="Could not activate the current hotkey. Please try again." />
    </Alert>
  );
};

const useShortcutReadiness = (requireLoaded: boolean) => {
  const hotkeysStatus = useAppStore((state) => state.settings.hotkeysStatus);
  useEffect(() => {
    if (requireLoaded && hotkeysStatus === "idle") void loadHotkeys();
  }, [requireLoaded, hotkeysStatus]);
  return {
    hotkeysStatus,
    shortcutsReady: !requireLoaded || hotkeysStatus === "success",
  };
};

export const HotkeySetting = ({
  title,
  description,
  actionName,
  buttonSize = "small",
  enabled,
  onEnabledChange,
  requireLoaded = false,
}: HotkeySettingProps) => {
  const titleId = useId();
  const { hotkeysStatus, shortcutsReady } = useShortcutReadiness(requireLoaded);
  const hasEnabledToggle = enabled !== undefined;
  const isEnabled = enabled ?? true;
  const hotkeys = useAppStore((state) =>
    state.settings.hotkeyIds
      .map((id) => state.hotkeyById[id])
      .filter(
        (hotkey): hotkey is Hotkey =>
          Boolean(hotkey) && hotkey.actionName === actionName,
      ),
  );
  const defaultCombos = getDefaultHotkeyCombosForAction(actionName);
  const conflictLabels = useHotkeyConflictLabels(actionName);
  const {
    saveKey,
    deleteHotkey,
    activationFailed,
    isActivating,
    retryActivation,
  } = useHotkeyPersistence(actionName);
  const {
    primaryHotkey,
    additionalHotkeys,
    primaryValue,
    isPrimaryUsingDefault,
    primaryIsDefault,
  } = derivePrimaryBinding(hotkeys, defaultCombos);

  // The write that establishes this action's first durable row, while it is in
  // flight: either keeping the inherited default or the first primary recording.
  // The row it publishes is optimistic, so a chord recorded after it started must
  // wait for its outcome rather than read that row as a durable primary. Without
  // the wait, a failed first write leaves the chord as the action's only binding
  // and retires the inherited default.
  const pendingPrimary = useRef<Promise<boolean> | undefined>(undefined);

  const trackPrimary = (write: Promise<boolean>): Promise<boolean> => {
    // Clear on rejection too: a rejected promise left in the ref would be handed
    // to every later caller, so no first row could ever be written again.
    const tracked = write.finally(() => {
      if (pendingPrimary.current === tracked)
        pendingPrimary.current = undefined;
    });
    pendingPrimary.current = tracked;
    return tracked;
  };

  const handlePrimaryChange = (keys: string[]) => {
    if (primaryHotkey) {
      logOnRejection(saveKey(primaryHotkey.id, keys), "save primary hotkey");
      return;
    }
    logOnRejection(
      trackPrimary(saveKey(undefined, keys)),
      "save primary hotkey",
    );
  };

  const handleRevertPrimary = () => {
    if (!primaryHotkey || defaultCombos.length === 0) {
      return;
    }
    logOnRejection(
      saveKey(primaryHotkey.id, defaultCombos[0]),
      "restore default hotkey",
    );
  };

  // "Add another" opens a recorder, it does not write a binding. Persisting an
  // empty row here would read as an explicit clear to getHotkeyCombosForAction
  // and switch off a platform default the user never touched, before a chord
  // was even entered. The row stays local until it has something to save.
  const [drafts, setDrafts] = useState<{ id: string; keys: string[] }[]>([]);
  // A draft is saved under its own id, so once the write publishes
  // optimistically the store row and the draft are the same binding. Only the
  // store row is shown from that moment: rendering both would list the chord
  // twice and count it twice while the write is on its way to disk. A failed
  // write takes the store row back out, which brings the draft, still holding
  // the chord, back into view.
  // Each draft's latest recording, readable after an await. A continuation that
  // resumes once a write lands has to ask this rather than the render's copy:
  // the row may have been deleted while the write was in flight, or recorded
  // again, and either way the chord the continuation captured is stale.
  const draftRevisions = useRef(new Map<string, number>());
  const savedIds = new Set(hotkeys.map((hotkey) => hotkey.id));
  const pendingDrafts = drafts.filter((draft) => !savedIds.has(draft.id));
  const draftRows: Hotkey[] = pendingDrafts.map((draft) => ({
    id: draft.id,
    actionName,
    keys: draft.keys,
  }));
  const bindingRows = [...additionalHotkeys, ...draftRows];
  const hotkeysCount = hotkeys.length + pendingDrafts.length;

  const handleAddBinding = () => {
    const id = createId();
    draftRevisions.current.set(id, 0);
    setDrafts((previous) => [...previous, { id, keys: [] }]);
  };

  const forgetDraft = (id: string) => {
    draftRevisions.current.delete(id);
    setDrafts((previous) => previous.filter((draft) => draft.id !== id));
  };

  const saveDraftBinding = (id: string, keys: string[]) => {
    logOnRejection(
      saveKey(id, keys).then((saved) => {
        if (saved) forgetDraft(id);
      }),
      "save additional hotkey",
    );
  };

  const keepDefaultCombo = (): Promise<boolean> =>
    pendingPrimary.current ??
    trackPrimary(saveKey(undefined, defaultCombos[0]));

  // The write a draft chord has to wait for, or nothing when the action already
  // has a durable row. A first-row write in flight decides the chord even though
  // the row it published makes the action look like it has a primary. Otherwise,
  // the first saved record ends the action's inheritance of its platform default,
  // so the default the primary row is showing has to be kept before the new chord
  // lands behind it: if keeping it fails, the chord must not be saved either, or
  // it would become the only binding and retire the default.
  const firstRowGate = (): Promise<boolean> | undefined => {
    const pending = pendingPrimary.current;
    if (pending) return pending;
    if (primaryHotkey || defaultCombos.length === 0) return undefined;
    return keepDefaultCombo();
  };

  // A draft chord lands only once the action's first row is durable, and only
  // while the draft still holds the recording this continuation captured.
  const commitDraftChord = (id: string, keys: string[], revision: number) => {
    const gate = firstRowGate();
    if (!gate) {
      saveDraftBinding(id, keys);
      return;
    }
    logOnRejection(
      gate.then((saved) => {
        // The user can delete the draft, or record a different chord into it,
        // while the first row is still in flight. Saving the captured chord then
        // would persist a row they removed or overwrite the newer recording,
        // which is already queued ahead of this continuation.
        if (saved && draftRevisions.current.get(id) === revision) {
          saveDraftBinding(id, keys);
        }
      }),
      "save additional hotkey",
    );
  };

  const updateDraftBinding = (id: string, keys: string[]) => {
    // The draft keeps the chord it captured until the write is known to have
    // landed. Dropping it first would leave nothing on screen when the save
    // fails and rolls back, so the press the user just made would be lost.
    const revision = (draftRevisions.current.get(id) ?? 0) + 1;
    draftRevisions.current.set(id, revision);
    setDrafts((previous) =>
      previous.map((draft) => (draft.id === id ? { ...draft, keys } : draft)),
    );
    if (keys.length === 0) return;
    commitDraftChord(id, keys, revision);
  };

  // The handlers act on the row the user can see. Once a draft's write has
  // published, the visible row is the saved one, so editing or deleting it goes
  // through the durable path even though the draft is still waiting to be
  // dropped.
  const handleUpdateBinding = (id: string, keys: string[]) => {
    // A draft whose write already published is showing as the store row, but its
    // backup still has to follow the newest chord: if the writes fail, the
    // rollback reveals the draft again, and it must hold what was last recorded
    // rather than the chord the first attempt captured.
    if (draftRevisions.current.has(id)) {
      updateDraftBinding(id, keys);
      return;
    }
    logOnRejection(saveKey(id, keys), "save additional hotkey");
  };

  const handleDeleteBinding = (id: string) => {
    const isDraftRow = pendingDrafts.some((draft) => draft.id === id);
    // Either way the draft goes: a draft whose write is still in flight is
    // showing as the published row, and keeping it would bring the row back
    // when the delete takes it out of the store before the save settles.
    forgetDraft(id);
    if (isDraftRow) return;
    logOnRejection(deleteHotkey(id), "delete additional hotkey");
  };

  const buttonLabel = addBindingLabel(hotkeysCount, defaultCombos.length);

  const handleToggle = (event: React.ChangeEvent<HTMLInputElement>) => {
    const newEnabled = event.target.checked;
    onEnabledChange?.(newEnabled);

    if (newEnabled && !primaryHotkey && defaultCombos.length > 0) {
      logOnRejection(keepDefaultCombo(), "enable default hotkey");
    }
  };

  const handleDisable = () => {
    onEnabledChange?.(false);
  };

  return (
    <Stack
      direction="row"
      spacing={2}
      useFlexGap
      sx={{
        alignItems: "flex-start",
        flexWrap: "wrap",
      }}
    >
      <Stack
        spacing={1}
        sx={{
          flex: "1 1 240px",
          minWidth: "min(240px, 100%)",
          overflowWrap: "anywhere",
        }}
      >
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          sx={{
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <Typography id={titleId} variant="body1" sx={{ fontWeight: 600 }}>
            {title}
          </Typography>
          {hasEnabledToggle && (
            <Switch
              size="small"
              checked={isEnabled}
              disabled={!shortcutsReady}
              onChange={handleToggle}
              slotProps={{
                input: {
                  "aria-label": "Enable hotkey",
                },
              }}
            />
          )}
        </Stack>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          {description}
        </Typography>
      </Stack>
      <ShortcutSettingStatus
        shortcutsReady={shortcutsReady}
        hotkeysStatus={hotkeysStatus}
        activationFailed={activationFailed}
        isActivating={isActivating}
        retryActivation={retryActivation}
      />
      {isEnabled && shortcutsReady && (
        <>
          <HotkeyControls
            titleId={titleId}
            primaryValue={primaryValue}
            primaryHotkey={primaryHotkey}
            additionalHotkeys={bindingRows}
            hasEnabledToggle={hasEnabledToggle}
            isPrimaryUsingDefault={isPrimaryUsingDefault}
            primaryIsDefault={primaryIsDefault}
            defaultCombos={defaultCombos}
            hotkeysCount={hotkeysCount}
            buttonLabel={buttonLabel}
            buttonSize={buttonSize}
            onChangePrimary={handlePrimaryChange}
            onUpdateHotkey={handleUpdateBinding}
            onDeleteHotkey={handleDeleteBinding}
            onRevertPrimary={handleRevertPrimary}
            onDisable={handleDisable}
            onAdd={handleAddBinding}
          />
          <Box
            sx={{
              flexBasis: "100%",
              display: conflictLabels.length > 0 ? "block" : "contents",
            }}
          >
            <ShortcutConflictWarning labels={conflictLabels} />
          </Box>
        </>
      )}
    </Stack>
  );
};

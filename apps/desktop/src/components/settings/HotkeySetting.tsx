import { Ban, Plus, RotateCcw, X } from "lucide-react";
import { Button, IconButton, Stack, Switch, Typography } from "@mui/material";
import type { Hotkey } from "@maus-inc/types";
import { useId, type ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { getHotkeyRepo } from "../../repos";
import { produceAppState, useAppStore } from "../../store";
import { upsertHotkey } from "../../utils/app.utils";
import { createId } from "../../utils/id.utils";
import {
  enqueueHotkeyWrite,
  markOptimisticHotkeyWrite,
  setOnboardingSavedHotkey,
} from "../../utils/hotkey-write-queue";
import { beginLocalDataWrite } from "../../utils/local-data-write-gate";
import {
  getDefaultHotkeyCombosForAction,
  getHotkeyCombosForAction,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { HotKey } from "../common/HotKey";
import { settingDisabledGlyphProps } from "./setting-row-chassis";

export type HotkeySettingProps = {
  title: ReactNode;
  description: ReactNode;
  actionName: string;
  buttonSize?: "small" | "medium";
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
};

const areCombosEqual = (a: string[], b: string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

const isSubsetOrEqualCombo = (a: string[], b: string[]) => {
  if (a.length === 0 || a.length > b.length) return false;
  const bSet = new Set(b.map((k) => k.toLowerCase()));
  return a.every((k) => bSet.has(k.toLowerCase()));
};

const HotkeyControlsFooter = ({
  hasConflict,
  hasEnabledToggle,
  hotkeysCount,
  defaultCombos,
  buttonLabel,
  buttonSize,
  onAdd,
}: {
  hasConflict: boolean;
  hasEnabledToggle: boolean;
  hotkeysCount: number;
  defaultCombos: string[][];
  buttonLabel: ReactNode;
  buttonSize: "small" | "medium";
  onAdd: () => void;
}) => {
  const canAdd =
    !hasEnabledToggle && (hotkeysCount > 0 || defaultCombos.length > 0);
  return (
    <>
      {hasConflict && (
        <Typography
          variant="caption"
          sx={{
            color: "warning.main",
            maxWidth: "min(220px, 100%)",
            textAlign: "right",
          }}
        >
          <FormattedMessage defaultMessage="This shortcut overlaps with another. One may trigger both actions." />
        </Typography>
      )}
      {canAdd && (
        <Button
          variant="text"
          startIcon={<Plus size={20} strokeWidth={1.9} />}
          size={buttonSize}
          sx={{ py: 0.5 }}
          onClick={onAdd}
        >
          <Typography
            variant="body2"
            sx={{
              fontWeight: 500,
            }}
          >
            {buttonLabel}
          </Typography>
        </Button>
      )}
    </>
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
        <Ban {...settingDisabledGlyphProps} size={20} />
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
          <X {...settingDisabledGlyphProps} size={20} />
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
          <RotateCcw {...settingDisabledGlyphProps} size={20} />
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
    <span id={`${labelPrefix}-${index}`} hidden>
      <FormattedMessage
        defaultMessage="Additional shortcut {number}"
        values={{ number: index + 1 }}
      />
    </span>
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
      <X {...settingDisabledGlyphProps} size={20} />
    </IconButton>
  </Stack>
);

const HotkeyControls = ({
  titleId,
  primaryValue,
  primaryHotkey,
  additionalHotkeys,
  hasEnabledToggle,
  isPrimaryUsingDefault,
  defaultCombos,
  hasConflict,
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
  defaultCombos: string[][];
  hasConflict: boolean;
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
        hasConflict={hasConflict}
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

export const HotkeySetting = ({
  title,
  description,
  actionName,
  buttonSize = "small",
  enabled,
  onEnabledChange,
}: HotkeySettingProps) => {
  const intl = useIntl();
  const titleId = useId();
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

  const hasConflict = useAppStore((state) => {
    const myCombos = getHotkeyCombosForAction(state, actionName);
    if (myCombos.length === 0) return false;

    const otherActions = new Set(
      Object.values(state.hotkeyById)
        .filter((h) => h.actionName !== actionName && h.keys.length > 0)
        .map((h) => h.actionName),
    );

    for (const otherAction of otherActions) {
      const otherCombos = getHotkeyCombosForAction(state, otherAction);
      for (const mine of myCombos) {
        for (const other of otherCombos) {
          if (
            isSubsetOrEqualCombo(mine, other) ||
            isSubsetOrEqualCombo(other, mine)
          ) {
            return true;
          }
        }
      }
    }
    return false;
  });

  const synchronizeSavedHotkeys = async () => {
    try {
      await syncHotkeyCombosToNative();
    } catch (error) {
      console.error("Failed to synchronize hotkey", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage:
            "Could not activate the current hotkey. Please try again.",
        }),
      );
    }
  };

  const saveKey = async (id?: string, keys?: string[]) => {
    const newValue: Hotkey = {
      id: id ?? createId(),
      actionName,
      keys: keys ?? [],
    };

    const releaseWrite = beginLocalDataWrite();
    if (!releaseWrite) {
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to save hotkey. Please try again.",
        }),
      );
      return;
    }
    try {
      markOptimisticHotkeyWrite(newValue.actionName, newValue.id);
      produceAppState(
        (draft) => upsertHotkey(draft, newValue),
        releaseWrite.lease,
      );
      await enqueueHotkeyWrite(async () => {
        await getHotkeyRepo().saveHotkey(newValue, releaseWrite.lease);
        setOnboardingSavedHotkey(newValue.id, newValue);
        await synchronizeSavedHotkeys();
      });
    } catch (error) {
      console.error("Failed to save hotkey", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to save hotkey. Please try again.",
        }),
      );
    } finally {
      releaseWrite();
    }
  };

  const handleDeleteHotkey = async (id: string) => {
    const releaseWrite = beginLocalDataWrite();
    if (!releaseWrite) {
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to delete hotkey. Please try again.",
        }),
      );
      return;
    }
    try {
      const action = useAppStore.getState().hotkeyById[id]?.actionName;
      if (action) markOptimisticHotkeyWrite(action, id);
      produceAppState((draft) => {
        Reflect.deleteProperty(draft.hotkeyById, id);
        draft.settings.hotkeyIds = draft.settings.hotkeyIds.filter(
          (hid) => hid !== id,
        );
      }, releaseWrite.lease);
      await enqueueHotkeyWrite(async () => {
        await getHotkeyRepo().deleteHotkey(id, releaseWrite.lease);
        setOnboardingSavedHotkey(id);
        await synchronizeSavedHotkeys();
      });
    } catch (error) {
      console.error("Failed to delete hotkey", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to delete hotkey. Please try again.",
        }),
      );
    } finally {
      releaseWrite();
    }
  };

  const [primaryHotkey, ...additionalHotkeys] = hotkeys;
  const showDefaultAsPrimary = !primaryHotkey && defaultCombos.length > 0;
  const primaryValue =
    primaryHotkey?.keys ?? (showDefaultAsPrimary ? defaultCombos[0] : []);
  const isPrimaryUsingDefault =
    primaryHotkey != null &&
    defaultCombos.some((combo) => areCombosEqual(combo, primaryHotkey.keys));

  const handlePrimaryChange = (keys: string[]) => {
    if (primaryHotkey) {
      void saveKey(primaryHotkey.id, keys);
      return;
    }
    void saveKey(undefined, keys);
  };

  const handleRevertPrimary = () => {
    if (!primaryHotkey || defaultCombos.length === 0) {
      return;
    }
    void saveKey(primaryHotkey.id, defaultCombos[0]);
  };

  const buttonLabel =
    hotkeys.length === 0 && defaultCombos.length === 0 ? (
      <FormattedMessage defaultMessage="Set hotkey" />
    ) : (
      <FormattedMessage defaultMessage="Add another" />
    );

  const handleToggle = (event: React.ChangeEvent<HTMLInputElement>) => {
    const newEnabled = event.target.checked;
    onEnabledChange?.(newEnabled);

    if (newEnabled && !primaryHotkey && defaultCombos.length > 0) {
      void saveKey(undefined, defaultCombos[0]);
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
          <Typography
            id={titleId}
            variant="body1"
            sx={{
              fontWeight: "bold",
            }}
          >
            {title}
          </Typography>
          {hasEnabledToggle && (
            <Switch
              size="small"
              checked={isEnabled}
              onChange={handleToggle}
              slotProps={{
                input: {
                  "aria-label": "Enable hotkey",
                },
              }}
            />
          )}
        </Stack>
        <Typography variant="body2">{description}</Typography>
      </Stack>
      {isEnabled && (
        <HotkeyControls
          titleId={titleId}
          primaryValue={primaryValue}
          primaryHotkey={primaryHotkey}
          additionalHotkeys={additionalHotkeys}
          hasEnabledToggle={hasEnabledToggle}
          isPrimaryUsingDefault={isPrimaryUsingDefault}
          defaultCombos={defaultCombos}
          hasConflict={hasConflict}
          hotkeysCount={hotkeys.length}
          buttonLabel={buttonLabel}
          buttonSize={buttonSize}
          onChangePrimary={handlePrimaryChange}
          onUpdateHotkey={(id, keys) => void saveKey(id, keys)}
          onDeleteHotkey={(id) => void handleDeleteHotkey(id)}
          onRevertPrimary={handleRevertPrimary}
          onDisable={handleDisable}
          onAdd={() => void saveKey()}
        />
      )}
    </Stack>
  );
};

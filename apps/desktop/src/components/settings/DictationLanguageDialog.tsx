import { Plus, X } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  Select,
  SelectChangeEvent,
  Stack,
  Typography,
} from "@mui/material";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { getAppState, produceAppState, useAppStore } from "../../store";
import type { Hotkey } from "@maus-inc/types";
import { createId } from "../../utils/id.utils";
import {
  ADDITIONAL_LANGUAGE_HOTKEY_PREFIX,
  DICTATE_HOTKEY,
  getAdditionalLanguageEntries,
  getDictationPrimaryRowId,
  getHotkeyCombosForAction,
} from "../../utils/keyboard.utils";
import {
  DICTATION_LANGUAGE_OPTIONS,
  KEYBOARD_LAYOUT_LANGUAGE,
} from "../../utils/language.utils";
import { useShortcutRowConflictLabels } from "./shortcut-row-conflicts";
import {
  ShortcutConflictWarning,
  type ShortcutConflictLabel,
} from "./ShortcutConflictWarning";
import { SHORTCUT_COPY } from "./shortcut-copy";
import {
  chromeSelectMenuItemSx,
  chromeSelectMenuProps,
} from "../common/chromeMenu";
import { getDetectedSystemLocale, getMyUser } from "../../utils/user.utils";
import { HotKey } from "../common/HotKey";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { shortcutRetryButtonSx } from "../common/shortcut-retry.styles";
import {
  DictationHotkeyActivationError,
  saveDictationLanguageSettings,
} from "./save-dictation-language-settings";
import { ShortcutGroupConflictAlert } from "./ShortcutGroupConflictAlert";
import { useShortcutConflictRecovery } from "./useShortcutConflictRecovery";

type DictationLanguageRowProps = {
  language: string;
  hotkeyKeys: string[];
  conflictLabels: ShortcutConflictLabel[];
  onLanguageChange: (language: string) => void;
  onHotkeyChange: (keys: string[]) => void;
  onDelete?: () => void;
  canDelete: boolean;
  index: number;
  disabled: boolean;
};

const DictationLanguageRow = ({
  language,
  hotkeyKeys,
  conflictLabels,
  onLanguageChange,
  onHotkeyChange,
  onDelete,
  canDelete,
  index,
  disabled,
}: DictationLanguageRowProps) => {
  const intl = useIntl();
  const handleLanguageChange = (event: SelectChangeEvent<string>) => {
    onLanguageChange(event.target.value);
  };

  return (
    <Stack spacing={0.75} sx={{ width: "100%" }}>
      <Stack
        direction="row"
        spacing={1}
        useFlexGap
        sx={{
          alignItems: "center",
          flexWrap: "wrap",
          width: "100%",
        }}
      >
        <Box sx={{ flex: 1, minWidth: 120 }}>
          <Select
            value={language}
            disabled={disabled}
            onChange={handleLanguageChange}
            inputProps={{
              "aria-label": intl.formatMessage(
                { defaultMessage: "Language {number}" },
                { number: index + 1 },
              ),
            }}
            size="small"
            variant="outlined"
            fullWidth
            MenuProps={chromeSelectMenuProps}
          >
            {DICTATION_LANGUAGE_OPTIONS.map(([value, label]) => (
              <MenuItem key={value} value={value} sx={chromeSelectMenuItemSx}>
                {label}
              </MenuItem>
            ))}
          </Select>
        </Box>
        <HotKey
          value={hotkeyKeys}
          disabled={disabled}
          onChange={onHotkeyChange}
          ariaLabel={intl.formatMessage(
            { defaultMessage: "Hotkey for language {number}" },
            { number: index + 1 },
          )}
        />
        {canDelete && (
          <IconButton
            size="small"
            disabled={disabled}
            onClick={onDelete}
            aria-label={intl.formatMessage(
              { defaultMessage: "Remove language {number}" },
              { number: index + 1 },
            )}
          >
            <X size={16} strokeWidth={1.9} />
          </IconButton>
        )}
      </Stack>
      <ShortcutConflictWarning labels={conflictLabels} />
    </Stack>
  );
};

type LanguageRow = {
  rowId: string;
  language: string;
  hotkeyKeys: string[];
};

const LANGUAGE_LABELS = new Map(DICTATION_LANGUAGE_OPTIONS);

const languageLabel = (code: string): string =>
  LANGUAGE_LABELS.get(code) ?? code;

const languageRowKeys = (row: LanguageRow): string[] => row.hotkeyKeys;

// The first row is the primary dictation key, so a row that overlaps it names
// "Hold to dictate"; other rows name their language.
const languageRowLabel = (
  row: LanguageRow,
  index: number,
): ShortcutConflictLabel => ({
  id: row.rowId,
  label:
    index === 0 ? SHORTCUT_COPY.dictate.title : languageLabel(row.language),
});

// What the save replaces, read in save-dictation-language-settings.ts rather
// than inferred from the DELETE alone: it rewrites one dictate row and every
// additional-language row, but untouchedDictationRows collects the other dictate
// bindings and passes them back into the same replace, so those survive the
// commit. The draft therefore owns that one dictate row and the whole
// additional-language family, and a second "Hold to dictate" binding added
// through Keyboard shortcuts stays a counterpart worth naming.
//
// The row is named by id, using the same rule the save uses, because a position
// in the filtered combo list is not that row: a cleared dictate row is dropped
// from the list, and store order need not match the id order the save sorts by.
const ownsAdditionalLanguage = (binding: Hotkey): boolean =>
  binding.actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX);

const useLanguageDraft = (open: boolean) => {
  const storePrimaryLanguage = useAppStore((state) => {
    const user = getMyUser(state);
    return user?.preferredLanguage ?? getDetectedSystemLocale();
  });
  const hotkeysStatus = useAppStore((state) => state.settings.hotkeysStatus);
  const [rows, setRows] = useState<LanguageRow[]>([]);
  const [hasDraft, setHasDraft] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const saveInFlight = useRef(false);
  // These flags share the lifetime of one draft and must reset together.
  const draftFlags = useRef({
    edited: false,
    editedPrimaryLanguage: false,
    recoveryPending: false,
  });
  const initialLanguage = useRef(storePrimaryLanguage);
  const hotkeySnapshot = useRef<Hotkey[] | null>(null);

  useEffect(() => {
    if (open && hotkeysStatus === "idle") void loadHotkeys();
  }, [open, hotkeysStatus]);

  const resetDraft = useCallback(() => {
    const state = getAppState();
    const primaryLanguage =
      getMyUser(state)?.preferredLanguage ?? getDetectedSystemLocale();
    initialLanguage.current = primaryLanguage;
    draftFlags.current.editedPrimaryLanguage = false;
    hotkeySnapshot.current = Object.values(state.hotkeyById).map((hotkey) => ({
      ...hotkey,
      keys: [...hotkey.keys],
    }));
    const primaryId = getDictationPrimaryRowId(hotkeySnapshot.current);
    // Save rewrites this exact row, including an explicitly cleared shortcut.
    // The filtered combo selector would instead borrow another dictate binding.
    const primaryKeys =
      primaryId === undefined
        ? (getHotkeyCombosForAction(state, DICTATE_HOTKEY)[0] ?? [])
        : (state.hotkeyById[primaryId]?.keys ?? []);
    setRows([
      {
        rowId: createId(),
        language: primaryLanguage,
        hotkeyKeys: primaryKeys,
      },
      ...getAdditionalLanguageEntries(state).map((entry) => ({
        rowId: createId(),
        language: entry.language,
        hotkeyKeys: entry.hotkeyCombos[0] ?? [],
      })),
    ]);
    setHasDraft(true);
  }, []);

  useEffect(() => {
    if (!open) {
      draftFlags.current.edited = false;
      draftFlags.current.editedPrimaryLanguage = false;
      draftFlags.current.recoveryPending = false;
      hotkeySnapshot.current = null;
      setHasDraft(false);
      setSaveFailed(false);
      return;
    }
    // Focusing a recorder starts an edit before the first key arrives. Keep
    // its row identity and original transaction baseline through a refresh.
    if (hasDraft && getAppState().isRecordingHotkey)
      draftFlags.current.edited = true;
    // Only an explicit conflict reload replaces an edited draft.
    if (
      hotkeysStatus !== "success" ||
      draftFlags.current.edited ||
      draftFlags.current.recoveryPending
    )
      return;
    resetDraft();
  }, [open, hotkeysStatus, resetDraft]);

  useEffect(() => {
    if (
      !open ||
      !hasDraft ||
      draftFlags.current.editedPrimaryLanguage ||
      draftFlags.current.recoveryPending ||
      saveInFlight.current
    )
      return;
    // Update only the untouched language, not the shortcut draft or its CAS
    // baseline. A focused recorder must keep its row identity and captured keys.
    setRows((previous) =>
      previous.map((row, index) =>
        index === 0 && row.language !== storePrimaryLanguage
          ? { ...row, language: storePrimaryLanguage }
          : row,
      ),
    );
    initialLanguage.current = storePrimaryLanguage;
  }, [open, hasDraft, storePrimaryLanguage]);

  return {
    rows,
    setRows,
    hasDraft,
    hotkeysStatus,
    draftFlags,
    isSaving,
    setIsSaving,
    saveFailed,
    setSaveFailed,
    contentRef,
    saveInFlight,
    initialLanguage,
    hotkeySnapshot,
    resetDraft,
  };
};

const saveLanguageDraft = async (
  draft: ReturnType<typeof useLanguageDraft>,
  hasConflict: boolean,
  markConflict: () => void,
) => {
  const {
    rows,
    hasDraft,
    initialLanguage,
    hotkeySnapshot,
    draftFlags,
    saveInFlight,
    setIsSaving,
    setSaveFailed,
    contentRef,
  } = draft;
  if (
    saveInFlight.current ||
    hasConflict ||
    !hasDraft ||
    getAppState().settings.hotkeysStatus !== "success" ||
    rows.length === 0
  )
    return;
  // An untouched primary language is not a write intent. Read it at the click,
  // even if React has not rendered the latest preference yet; matching the two
  // language arguments also keeps the queued save from writing it later.
  const currentLanguage =
    getMyUser(getAppState())?.preferredLanguage ?? getDetectedSystemLocale();
  const saveRows = draftFlags.current.editedPrimaryLanguage
    ? rows
    : rows.map((row, index) =>
        index === 0 ? { ...row, language: currentLanguage } : row,
      );
  const baselineLanguage = draftFlags.current.editedPrimaryLanguage
    ? initialLanguage.current
    : currentLanguage;
  // A refresh during this transaction must not replace the draft or baseline.
  draftFlags.current.edited = true;
  saveInFlight.current = true;
  setIsSaving(true);
  try {
    await saveDictationLanguageSettings(
      saveRows,
      currentLanguage,
      baselineLanguage,
      hotkeySnapshot.current ?? undefined,
      draftFlags.current.editedPrimaryLanguage,
    );
    produceAppState((state) => {
      state.settings.dictationLanguageDialogOpen = false;
    });
  } catch (error) {
    console.error("Failed to save dictation language settings", error);
    if (String(error).includes("DICTATION_HOTKEYS_CHANGED")) {
      draftFlags.current.recoveryPending = true;
      setSaveFailed(false);
      markConflict();
    } else {
      // The database transaction may have committed before activation failed.
      if (error instanceof DictationHotkeyActivationError) {
        hotkeySnapshot.current = error.committedHotkeys;
      }
      setSaveFailed(true);
    }
    if (contentRef.current) contentRef.current.scrollTop = 0;
  } finally {
    saveInFlight.current = false;
    setIsSaving(false);
  }
};

const LanguageSaveAlert = ({
  hasConflict,
  reloading,
  reloadFailed,
  reload,
  saveFailed,
}: {
  hasConflict: boolean;
  reloading: boolean;
  reloadFailed: boolean;
  reload: () => Promise<void>;
  saveFailed: boolean;
}) => {
  if (hasConflict) {
    return (
      <ShortcutGroupConflictAlert
        reloading={reloading}
        reloadFailed={reloadFailed}
        partialLanguageSave
        onReload={() => void reload()}
      />
    );
  }
  if (!saveFailed) return null;
  return (
    <Alert
      severity="error"
      variant="outlined"
      icon={false}
      sx={{ "@media (max-height: 400px)": { py: 0.5 } }}
    >
      <FormattedMessage defaultMessage="Save incomplete. Some changes may be saved. Retry or check settings after closing." />
    </Alert>
  );
};

const LanguageHotkeyStatus = ({
  hotkeysStatus,
  hasConflict,
  hasDraft,
}: {
  hotkeysStatus: ReturnType<typeof useLanguageDraft>["hotkeysStatus"];
  hasConflict: boolean;
  hasDraft: boolean;
}) => {
  if (hotkeysStatus === "error" && !hasConflict) {
    return (
      <Stack
        direction="row"
        spacing={2}
        useFlexGap
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
        }}
      >
        <Typography variant="body2" color="text.secondary" role="status">
          <FormattedMessage defaultMessage="Could not load shortcuts" />
        </Typography>
        <Button
          size="small"
          onClick={() => void loadHotkeys()}
          sx={{ ...shortcutRetryButtonSx, ml: "auto" }}
        >
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      </Stack>
    );
  }
  if (hotkeysStatus !== "error" && (hotkeysStatus !== "success" || !hasDraft)) {
    return (
      <Typography variant="body2" color="text.secondary" role="status">
        <FormattedMessage defaultMessage="Loading shortcuts" />
      </Typography>
    );
  }
  return null;
};

const LanguageDraftRows = ({
  rows,
  disabled,
  rowConflictLabels,
  onLanguageChange,
  onHotkeyChange,
  onDelete,
  onAdd,
}: {
  rows: LanguageRow[];
  disabled: boolean;
  rowConflictLabels: ShortcutConflictLabel[][];
  onLanguageChange: (rowId: string, language: string) => void;
  onHotkeyChange: (rowId: string, keys: string[]) => void;
  onDelete: (rowId: string) => void;
  onAdd: () => void;
}) => (
  <>
    {rows.map((row, index) => (
      <Fragment key={row.rowId}>
        {index === 0 && (
          <Typography
            variant="caption"
            sx={{ color: "text.secondary", fontWeight: 600 }}
          >
            <FormattedMessage defaultMessage="Primary language" />
          </Typography>
        )}
        {index === 1 && (
          <Typography
            variant="caption"
            sx={{ color: "text.secondary", fontWeight: 600, pt: 1 }}
          >
            <FormattedMessage defaultMessage="Additional languages" />
          </Typography>
        )}
        <DictationLanguageRow
          disabled={disabled}
          index={index}
          language={row.language}
          hotkeyKeys={row.hotkeyKeys}
          conflictLabels={rowConflictLabels[index] ?? []}
          onLanguageChange={(language) => onLanguageChange(row.rowId, language)}
          onHotkeyChange={(keys) => onHotkeyChange(row.rowId, keys)}
          onDelete={() => onDelete(row.rowId)}
          canDelete={rows.length > 1}
        />
      </Fragment>
    ))}
    <Button
      variant="text"
      startIcon={<Plus size={18} strokeWidth={1.9} />}
      size="small"
      onClick={onAdd}
      disabled={disabled}
      sx={{ alignSelf: "flex-end", py: 0.5 }}
    >
      <Typography variant="body2" sx={{ fontWeight: 500 }}>
        <FormattedMessage defaultMessage="Add language" />
      </Typography>
    </Button>
  </>
);

export const DictationLanguageDialog = () => {
  const titleId = useId();
  const descriptionId = useId();
  const open = useAppStore(
    (state) => state.settings.dictationLanguageDialogOpen,
  );
  const draft = useLanguageDraft(open);
  const {
    rows,
    setRows,
    hasDraft,
    hotkeysStatus,
    draftFlags,
    isSaving,
    saveFailed,
    setSaveFailed,
    contentRef,
    saveInFlight,
    resetDraft,
  } = draft;
  const { hasConflict, reloading, reloadFailed, markConflict, reload } =
    useShortcutConflictRecovery(open, "dictationLanguageDialogOpen", () => {
      draftFlags.current.edited = false;
      draftFlags.current.recoveryPending = false;
      setSaveFailed(false);
      resetDraft();
    });

  const handleClose = () => {
    if (saveInFlight.current) return;
    produceAppState((draft) => {
      draft.settings.dictationLanguageDialogOpen = false;
    });
  };

  const handleLanguageChange = (rowId: string, language: string) => {
    draftFlags.current.edited = true;
    if (rows[0]?.rowId === rowId)
      draftFlags.current.editedPrimaryLanguage = true;
    setRows((prev) =>
      prev.map((r) => (r.rowId === rowId ? { ...r, language } : r)),
    );
  };

  const handleHotkeyChange = (rowId: string, keys: string[]) => {
    draftFlags.current.edited = true;
    setRows((prev) =>
      prev.map((r) => (r.rowId === rowId ? { ...r, hotkeyKeys: keys } : r)),
    );
  };

  const handleDelete = (rowId: string) => {
    draftFlags.current.edited = true;
    if (rows[0]?.rowId === rowId)
      draftFlags.current.editedPrimaryLanguage = true;
    setRows((prev) => prev.filter((r) => r.rowId !== rowId));
  };

  const handleAddLanguage = () => {
    draftFlags.current.edited = true;
    const usedLanguages = new Set(rows.map((r) => r.language));
    const available = DICTATION_LANGUAGE_OPTIONS.find(
      ([value]) =>
        value !== KEYBOARD_LAYOUT_LANGUAGE && !usedLanguages.has(value),
    );
    const language = available
      ? available[0]
      : DICTATION_LANGUAGE_OPTIONS[1][0];
    setRows((prev) => [
      ...prev,
      { rowId: createId(), language, hotkeyKeys: [] },
    ]);
  };

  const handleSave = () => saveLanguageDraft(draft, hasConflict, markConflict);

  // The dictate row the save rewrites, by the save's own id-ordered rule. A
  // primitive selector keeps this stable across store ticks.
  const primaryRowId = useAppStore((state) =>
    getDictationPrimaryRowId(Object.values(state.hotkeyById)),
  );
  const ownsDictationBinding = useCallback(
    (binding: Hotkey) =>
      ownsAdditionalLanguage(binding) || binding.id === primaryRowId,
    [primaryRowId],
  );
  const rowConflictLabels = useShortcutRowConflictLabels(
    rows,
    languageRowKeys,
    languageRowLabel,
    ownsDictationBinding,
  );

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      slotProps={{ paper: { sx: { width: 480 } } }}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <DialogTitle id={`${titleId}-wrapper`}>
        <span id={titleId}>
          <FormattedMessage defaultMessage="Dictation language" />
        </span>
        <Typography
          id={descriptionId}
          variant="body2"
          sx={{
            color: "text.secondary",
            "@media (max-height: 400px)": { display: "none" },
          }}
        >
          <FormattedMessage defaultMessage="Configure multiple dictation languages with hotkeys." />
        </Typography>
      </DialogTitle>
      <DialogContent
        ref={contentRef}
        dividers
        sx={
          saveFailed || hasConflict
            ? { "@media (max-height: 400px)": { pt: 1 } }
            : undefined
        }
      >
        <Stack spacing={1}>
          <LanguageSaveAlert
            hasConflict={hasConflict}
            reloading={reloading}
            reloadFailed={reloadFailed}
            reload={reload}
            saveFailed={saveFailed}
          />
          <Typography
            aria-hidden
            variant="body2"
            color="text.secondary"
            sx={{
              display: "none",
              "@media (max-height: 400px)": { display: "block" },
            }}
          >
            <FormattedMessage defaultMessage="Configure multiple dictation languages with hotkeys." />
          </Typography>
          <LanguageHotkeyStatus
            hotkeysStatus={hotkeysStatus}
            hasConflict={hasConflict}
            hasDraft={hasDraft}
          />
          {(hotkeysStatus !== "error" || hasConflict) && hasDraft && (
            <LanguageDraftRows
              rows={rows}
              disabled={isSaving || hasConflict}
              rowConflictLabels={rowConflictLabels}
              onLanguageChange={handleLanguageChange}
              onHotkeyChange={handleHotkeyChange}
              onDelete={handleDelete}
              onAdd={handleAddLanguage}
            />
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose} disabled={isSaving}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={
            isSaving || hasConflict || !hasDraft || hotkeysStatus !== "success"
          }
          aria-busy={isSaving}
        >
          {isSaving ? (
            <BusyButtonLabel>
              <FormattedMessage defaultMessage="Save" />
            </BusyButtonLabel>
          ) : (
            <FormattedMessage defaultMessage="Save" />
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

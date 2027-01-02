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
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";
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
  withSelectListboxLabel,
} from "../common/chromeMenu";
import { getDetectedSystemLocale, getMyUser } from "../../utils/user.utils";
import { HotKey } from "../common/HotKey";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { saveDictationLanguageSettings } from "./save-dictation-language-settings";

type DictationLanguageRowProps = {
  language: string;
  hotkeyKeys: string[];
  conflictLabels: ShortcutConflictLabel[];
  onLanguageChange: (language: string) => void;
  onHotkeyChange: (keys: string[]) => void;
  onDelete?: (hadFocus: boolean) => void;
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
  const languageAccessibleName = intl.formatMessage(
    { defaultMessage: "Language {number}" },
    { number: index + 1 },
  );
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
            inputProps={{ "aria-label": languageAccessibleName }}
            size="small"
            variant="outlined"
            fullWidth
            MenuProps={withSelectListboxLabel(
              chromeSelectMenuProps,
              languageAccessibleName,
            )}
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
            onClick={(event) =>
              onDelete?.(document.activeElement === event.currentTarget)
            }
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
  const storePrimaryHotkeyKeys = useAppStore((state) => {
    const combos = getHotkeyCombosForAction(state, DICTATE_HOTKEY);
    return combos[0] ?? [];
  });
  const storeAdditionalEntries = useAppStore(getAdditionalLanguageEntries);

  const [rows, setRows] = useState<LanguageRow[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const saveInFlight = useRef(false);
  const initialLanguage = useRef(storePrimaryLanguage);
  const hotkeySnapshot = useRef<Hotkey[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setSaveFailed(false);
    initialLanguage.current = storePrimaryLanguage;
    // The rows below are a draft of this moment; the save asserts it, so a
    // shortcut written while the dialog is open is reported, not overwritten.
    hotkeySnapshot.current = Object.values(getAppState().hotkeyById);
    setRows([
      {
        rowId: createId(),
        language: storePrimaryLanguage,
        hotkeyKeys: storePrimaryHotkeyKeys,
      },
      ...storeAdditionalEntries.map((entry) => ({
        rowId: createId(),
        language: entry.language,
        hotkeyKeys: entry.hotkeyCombos[0] ?? [],
      })),
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return {
    storePrimaryLanguage,
    rows,
    setRows,
    isSaving,
    setIsSaving,
    saveFailed,
    setSaveFailed,
    contentRef,
    saveInFlight,
    initialLanguage,
    hotkeySnapshot,
  };
};

export const DictationLanguageDialog = () => {
  const titleId = useId();
  const descriptionId = useId();
  const addLanguageRef = useRef<HTMLButtonElement>(null);
  const restoreAfterDelete = useRef(false);
  const open = useAppStore(
    (state) => state.settings.dictationLanguageDialogOpen,
  );
  const {
    storePrimaryLanguage,
    rows,
    setRows,
    isSaving,
    setIsSaving,
    saveFailed,
    setSaveFailed,
    contentRef,
    saveInFlight,
    initialLanguage,
    hotkeySnapshot,
  } = useLanguageDraft(open);

  useLayoutEffect(() => {
    if (restoreAfterDelete.current) {
      restoreAfterDelete.current = false;
      addLanguageRef.current?.focus();
    }
  }, [rows]);

  const handleClose = () => {
    if (saveInFlight.current) return;
    produceAppState((draft) => {
      draft.settings.dictationLanguageDialogOpen = false;
    });
  };

  const handleLanguageChange = (rowId: string, language: string) => {
    setRows((prev) =>
      prev.map((r) => (r.rowId === rowId ? { ...r, language } : r)),
    );
  };

  const handleHotkeyChange = (rowId: string, keys: string[]) => {
    setRows((prev) =>
      prev.map((r) => (r.rowId === rowId ? { ...r, hotkeyKeys: keys } : r)),
    );
  };

  const handleDelete = (rowId: string, hadFocus: boolean) => {
    restoreAfterDelete.current = hadFocus;
    setRows((prev) => prev.filter((r) => r.rowId !== rowId));
  };

  const handleAddLanguage = () => {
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

  const handleSave = async () => {
    if (saveInFlight.current || rows.length === 0) return;
    saveInFlight.current = true;
    setIsSaving(true);
    try {
      await saveDictationLanguageSettings(
        rows,
        storePrimaryLanguage,
        initialLanguage.current,
        hotkeySnapshot.current ?? undefined,
      );
      produceAppState((draft) => {
        draft.settings.dictationLanguageDialogOpen = false;
      });
    } catch (error) {
      console.error("Failed to save dictation language settings", error);
      setSaveFailed(true);
      if (contentRef.current) contentRef.current.scrollTop = 0;
    } finally {
      saveInFlight.current = false;
      setIsSaving(false);
    }
  };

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

  const canDelete = rows.length > 1;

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
          saveFailed ? { "@media (max-height: 400px)": { pt: 1 } } : undefined
        }
      >
        <Stack spacing={1}>
          {saveFailed && (
            <Alert
              severity="error"
              variant="outlined"
              icon={false}
              sx={{ "@media (max-height: 400px)": { py: 0.5 } }}
            >
              <FormattedMessage defaultMessage="Save incomplete. Some changes may be saved. Retry or check settings after closing." />
            </Alert>
          )}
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
                disabled={isSaving}
                index={index}
                language={row.language}
                hotkeyKeys={row.hotkeyKeys}
                conflictLabels={rowConflictLabels[index] ?? []}
                onLanguageChange={(lang) =>
                  handleLanguageChange(row.rowId, lang)
                }
                onHotkeyChange={(keys) => handleHotkeyChange(row.rowId, keys)}
                onDelete={(hadFocus) => handleDelete(row.rowId, hadFocus)}
                canDelete={canDelete}
              />
            </Fragment>
          ))}
          <Button
            ref={addLanguageRef}
            variant="text"
            startIcon={<Plus size={18} strokeWidth={1.9} />}
            size="small"
            onClick={handleAddLanguage}
            disabled={isSaving}
            sx={{ alignSelf: "flex-end", py: 0.5 }}
          >
            <Typography variant="body2" sx={{ fontWeight: 500 }}>
              <FormattedMessage defaultMessage="Add language" />
            </Typography>
          </Button>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose} disabled={isSaving}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          aria-disabled={isSaving || undefined}
          aria-busy={isSaving}
          sx={{
            '&[aria-disabled="true"]': {
              color: "action.disabled",
              backgroundColor: "action.disabledBackground",
              boxShadow: "none",
              pointerEvents: "none",
            },
          }}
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

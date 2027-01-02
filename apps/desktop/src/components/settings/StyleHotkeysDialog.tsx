import { X } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Typography,
} from "@mui/material";
import type { Hotkey } from "@maus-inc/types";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { loadTones } from "../../actions/tone.actions";
import { getHotkeyRepo } from "../../repos";
import { produceAppState, useAppStore } from "../../store";
import { applyReplacedStyleHotkeys } from "../../utils/style-hotkey";
import { createId } from "../../utils/id.utils";
import { isLocalDataClearRequested } from "../../utils/local-data-write-gate";
import {
  getHotkeyCombosForAction,
  getSwitchToStyleActionName,
  SWITCH_TO_STYLE_HOTKEY_PREFIX,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { HotKey } from "../common/HotKey";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { useShortcutRowConflictLabels } from "./shortcut-row-conflicts";
import { revealFeedback } from "./reveal-feedback";
import {
  ShortcutConflictWarning,
  type ShortcutConflictLabel,
} from "./ShortcutConflictWarning";

type StyleHotkeyRow = {
  toneId: string;
  toneName: string;
  actionName: string;
  keys: string[];
};

const snapshotStyleHotkeys = (): Hotkey[] =>
  Object.values(useAppStore.getState().hotkeyById)
    .filter((hotkey) =>
      hotkey.actionName.startsWith(SWITCH_TO_STYLE_HOTKEY_PREFIX),
    )
    .map((hotkey) => ({ ...hotkey, keys: [...hotkey.keys] }));

const styleRowKeys = (row: StyleHotkeyRow): string[] => row.keys;
const styleRowLabel = (row: StyleHotkeyRow): ShortcutConflictLabel => ({
  id: row.toneId,
  label: row.toneName,
});
// The save sends one row per style and replace_hotkeys_by_prefix deletes the
// whole prefix family before inserting them, with no untouched rows carried
// over, so the draft alone decides conflicts inside this family.
const ownsStyleAction = (binding: Hotkey): boolean =>
  binding.actionName.startsWith(SWITCH_TO_STYLE_HOTKEY_PREFIX);

const STYLE_HOTKEY_SKELETON_WIDTHS = ["42%", "56%", "36%", "48%"] as const;

const StyleHotkeysDialogSkeleton = () => {
  const intl = useIntl();
  const barSx = useSkeletonBarSx();
  return (
    <Stack
      role="status"
      aria-busy="true"
      aria-label={intl.formatMessage({
        defaultMessage: "Loading style hotkeys",
      })}
      data-testid="style-hotkeys-dialog-skeleton"
      spacing={1.25}
    >
      {STYLE_HOTKEY_SKELETON_WIDTHS.map((nameWidth) => (
        <Stack
          key={nameWidth}
          direction="row"
          spacing={1.5}
          sx={{ alignItems: "center" }}
        >
          <Box
            sx={{
              ...barSx,
              width: 200,
              height: 40,
              borderRadius: 1,
              flexShrink: 0,
            }}
          />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box sx={{ ...barSx, width: nameWidth, height: 14 }} />
          </Box>
        </Stack>
      ))}
    </Stack>
  );
};

const useStyleHotkeysLoadState = (open: boolean, rowCount: number) => {
  const tonesStatus = useAppStore((state) => state.tones.status);
  const hotkeysStatus = useAppStore((state) => state.settings.hotkeysStatus);
  const hotkeysLoaded = hotkeysStatus === "success";

  useEffect(() => {
    if (open && rowCount === 0 && tonesStatus === "idle") {
      void loadTones();
    }
  }, [open, rowCount, tonesStatus]);

  const hasLoadError =
    (tonesStatus === "error" && rowCount === 0) || hotkeysStatus === "error";
  const isInitialLoading =
    !hasLoadError &&
    rowCount === 0 &&
    (tonesStatus === "idle" ||
      tonesStatus === "loading" ||
      hotkeysStatus === "loading");

  const retryLoad = () => {
    if (tonesStatus === "error" || rowCount === 0) {
      void loadTones();
    }
    if (hotkeysStatus === "error") {
      void loadHotkeys();
    }
  };

  return {
    hasLoadError,
    isInitialLoading,
    hotkeysLoaded,
    retryLoad,
  };
};

const buildDraftRows = (
  tones: Array<{ id: string; name: string }>,
  currentRows: StyleHotkeyRow[],
  editedToneIds: ReadonlySet<string>,
): StyleHotkeyRow[] => {
  const state = useAppStore.getState();
  const currentByToneId = new Map(
    currentRows.map((row) => [row.toneId, row] as const),
  );
  return tones.map((tone) => {
    const existing = currentByToneId.get(tone.id);
    if (existing && editedToneIds.has(tone.id)) {
      return { ...existing, toneName: tone.name };
    }
    const actionName = getSwitchToStyleActionName(tone.id);
    return {
      toneId: tone.id,
      toneName: tone.name,
      actionName,
      keys: getHotkeyCombosForAction(state, actionName)[0] ?? [],
    };
  });
};

const useStyleHotkeyDraft = (open: boolean) => {
  const toneById = useAppStore((state) => state.toneById);
  const tones = useMemo(
    () =>
      Object.values(toneById)
        .filter((tone) => !tone.isDeprecated)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [toneById],
  );
  const [rows, setRows] = useState<StyleHotkeyRow[]>([]);
  // The style group as it was read when the dialog opened. Native compares it
  // against the group it is about to replace, so a shortcut another dialog
  // saved meanwhile is reported instead of being deleted here.
  const [snapshot, setSnapshot] = useState<Hotkey[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const saveInFlight = useRef(false);
  const editedToneIds = useRef(new Set<string>());
  const [conflictReloadPending, setConflictReloadPending] = useState(false);
  const [hasStyleConflict, setHasStyleConflict] = useState(false);
  const { hasLoadError, isInitialLoading, hotkeysLoaded, retryLoad } =
    useStyleHotkeysLoadState(open, tones.length);

  useEffect(() => {
    if (!open) {
      editedToneIds.current.clear();
      return;
    }
    if (editedToneIds.current.size === 0) {
      setSnapshot(snapshotStyleHotkeys());
    }
    setRows((current) => buildDraftRows(tones, current, editedToneIds.current));
    // Snapshot persisted shortcuts when the dialog opens, the tone list
    // changes, or hotkeys finish loading. `editedToneIds` preserves both
    // edited rows and the starting snapshot for conflict detection.
  }, [open, tones, hotkeysLoaded]);

  useEffect(() => {
    if (!open) {
      setConflictReloadPending(false);
      setHasStyleConflict(false);
      return;
    }
    if (
      conflictReloadPending &&
      hotkeysLoaded &&
      !isLocalDataClearRequested()
    ) {
      // The failed or superseded conflict read has since recovered. Preserve
      // the edited rows, but base the next save on the snapshot just loaded.
      setSnapshot(snapshotStyleHotkeys());
      setConflictReloadPending(false);
      setHasStyleConflict(true);
    }
  }, [conflictReloadPending, hotkeysLoaded, open]);

  const updateRow = (toneId: string, keys: string[]) => {
    editedToneIds.current.add(toneId);
    setRows((current) =>
      current.map((candidate) =>
        candidate.toneId === toneId ? { ...candidate, keys } : candidate,
      ),
    );
  };

  return {
    rows,
    setRows,
    updateRow,
    editedToneIds,
    snapshot,
    setSnapshot,
    isSaving,
    setIsSaving,
    saveInFlight,
    hasLoadError,
    isInitialLoading,
    conflictReloadPending,
    setConflictReloadPending,
    hasStyleConflict,
    setHasStyleConflict,
    retryLoad,
  };
};

type StyleHotkeyRowViewProps = {
  row: StyleHotkeyRow;
  isSaving: boolean;
  conflictLabels: ShortcutConflictLabel[];
  onUpdateRow: (toneId: string, keys: string[]) => void;
};

const StyleHotkeyRowView = ({
  row,
  isSaving,
  conflictLabels,
  onUpdateRow,
}: StyleHotkeyRowViewProps) => {
  const intl = useIntl();
  return (
    <Stack spacing={0.75}>
      <Stack
        direction="row"
        spacing={1.5}
        useFlexGap
        sx={{ alignItems: "center", flexWrap: "wrap" }}
      >
        {/* A style name is the user's own text, so it can be one long unbroken
            word. Without a break rule it paints past its column and over the
            recorder. Give the name a usable starting width so the recorder
            wraps below it in a narrow dialog; minWidth 0 still permits a long
            word to break within that column. */}
        <Box sx={{ flex: "1 1 120px", minWidth: 0 }}>
          <Typography
            variant="body1"
            sx={{ fontWeight: 600, overflowWrap: "anywhere" }}
          >
            {row.toneName}
          </Typography>
        </Box>
        <HotKey
          ariaLabel={intl.formatMessage(
            { defaultMessage: "Shortcut for {style}" },
            { style: row.toneName },
          )}
          value={row.keys}
          disabled={isSaving}
          onChange={(keys) => onUpdateRow(row.toneId, keys)}
        />
        {row.keys.length > 0 && (
          <IconButton
            size="small"
            disabled={isSaving}
            aria-label={intl.formatMessage({
              defaultMessage: "Clear style hotkey",
            })}
            onClick={() => onUpdateRow(row.toneId, [])}
          >
            <X size={16} strokeWidth={1.9} />
          </IconButton>
        )}
      </Stack>
      <ShortcutConflictWarning labels={conflictLabels} />
    </Stack>
  );
};

const useStyleSaveFeedback = (open: boolean) => {
  const [saveError, setSaveError] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const dialogSession = useRef(0);

  useLayoutEffect(() => {
    dialogSession.current += 1;
  }, [open]);
  useEffect(() => {
    if (!open) setSaveError(null);
  }, [open]);
  useLayoutEffect(() => {
    if (saveError) revealFeedback(contentRef.current, feedbackRef.current);
  }, [saveError]);

  const beginSave = () => {
    const session = dialogSession.current;
    setSaveError(null);
    // A close/reopen can be triggered outside this dialog while its controls
    // are locked. Results belong to the session that started the request.
    const isCurrent = () =>
      dialogSession.current === session &&
      useAppStore.getState().settings.styleHotkeysDialogOpen;
    const reportSaveError = (error: unknown) => {
      if (isCurrent()) setSaveError(String(error));
      else showErrorSnackbar(error);
    };
    return { isCurrent, reportSaveError };
  };
  return { saveError, contentRef, feedbackRef, beginSave };
};

const StyleSaveError = ({
  message,
  feedbackRef,
}: {
  message: string | null;
  feedbackRef: RefObject<HTMLDivElement | null>;
}) =>
  message ? (
    <Alert
      ref={feedbackRef}
      severity="error"
      variant="outlined"
      sx={{ boxShadow: "none", overflowWrap: "anywhere" }}
    >
      {message}
    </Alert>
  ) : null;

const StyleLoadFeedback = ({
  hasLoadError,
  hasStyleConflict,
  isInitialLoading,
  rowCount,
  retryLoad,
}: {
  hasLoadError: boolean;
  hasStyleConflict: boolean;
  isInitialLoading: boolean;
  rowCount: number;
  retryLoad: () => void;
}) => (
  <>
    {hasLoadError && (
      <Alert
        severity="error"
        variant="outlined"
        data-testid="style-hotkeys-dialog-error"
        action={
          <Button color="inherit" size="small" onClick={retryLoad}>
            <FormattedMessage defaultMessage="Try again" />
          </Button>
        }
      >
        <FormattedMessage defaultMessage="Failed to load style hotkeys." />
      </Alert>
    )}
    {!hasLoadError && hasStyleConflict && (
      <Alert severity="warning" variant="outlined" sx={{ boxShadow: "none" }}>
        <FormattedMessage defaultMessage="Your style shortcuts changed in another window. Review them and save again." />
      </Alert>
    )}
    {isInitialLoading && <StyleHotkeysDialogSkeleton />}
    {!hasLoadError && !isInitialLoading && rowCount === 0 && (
      <Typography
        variant="body2"
        sx={{ color: "text.secondary", py: 2, textAlign: "center" }}
      >
        <FormattedMessage defaultMessage="No writing styles yet. Add a style to give it a shortcut." />
      </Typography>
    )}
  </>
);

const recoverStyleConflict = async ({
  error,
  isCurrent,
  reportSaveError,
  draft,
}: {
  error: unknown;
  isCurrent: () => boolean;
  reportSaveError: (error: unknown) => void;
  draft: Pick<
    ReturnType<typeof useStyleHotkeyDraft>,
    | "editedToneIds"
    | "setSnapshot"
    | "setRows"
    | "setConflictReloadPending"
    | "setHasStyleConflict"
  >;
}) => {
  const loaded = await loadHotkeys({ notifyOnError: false });
  if (!isCurrent()) {
    reportSaveError(error);
    return;
  }
  if (!loaded || useAppStore.getState().settings.hotkeysStatus !== "success") {
    draft.setConflictReloadPending(true);
    return;
  }
  draft.editedToneIds.current.clear();
  draft.setSnapshot(snapshotStyleHotkeys());
  draft.setRows((current) =>
    current.map((row) => ({
      ...row,
      keys:
        getHotkeyCombosForAction(useAppStore.getState(), row.actionName)[0] ??
        [],
    })),
  );
  draft.setHasStyleConflict(true);
};

export const StyleHotkeysDialog = () => {
  const titleId = useId();
  const descriptionId = useId();
  const open = useAppStore((state) => state.settings.styleHotkeysDialogOpen);
  const { saveError, contentRef, feedbackRef, beginSave } =
    useStyleSaveFeedback(open);
  const {
    rows,
    setRows,
    updateRow,
    editedToneIds,
    snapshot,
    setSnapshot,
    isSaving,
    setIsSaving,
    saveInFlight,
    hasLoadError,
    isInitialLoading,
    conflictReloadPending,
    setConflictReloadPending,
    hasStyleConflict,
    setHasStyleConflict,
    retryLoad,
  } = useStyleHotkeyDraft(open);
  const intl = useIntl();

  const rowConflictLabels = useShortcutRowConflictLabels(
    rows,
    styleRowKeys,
    styleRowLabel,
    ownsStyleAction,
  );

  const dismiss = () => {
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = false;
    });
  };

  const close = () => {
    if (!saveInFlight.current) dismiss();
  };

  const save = async () => {
    if (isSaving || saveInFlight.current || conflictReloadPending) return;
    saveInFlight.current = true;
    const { isCurrent, reportSaveError } = beginSave();
    setHasStyleConflict(false);
    setIsSaving(true);
    try {
      const state = useAppStore.getState();
      const prefix = SWITCH_TO_STYLE_HOTKEY_PREFIX;
      const existingIdByActionName = new Map(
        Object.values(state.hotkeyById)
          .filter((hotkey) => hotkey.actionName.startsWith(prefix))
          .map((hotkey) => [hotkey.actionName, hotkey.id]),
      );
      const next = rows
        .filter((row) => row.keys.length > 0)
        .map((row): Hotkey => ({
          id: existingIdByActionName.get(row.actionName) ?? createId(),
          actionName: row.actionName,
          keys: row.keys,
        }));

      const repo = getHotkeyRepo();
      const saved = await repo.replaceStyleHotkeys(
        prefix,
        next,
        undefined,
        snapshot,
      );

      produceAppState((draft) => {
        applyReplacedStyleHotkeys(draft, prefix, saved);
      });
      // The replacement committed, so this is what the next save has to send as
      // its expected snapshot. Without it a retry after a failed native sync
      // would send the pre-save rows and be rejected as changed elsewhere.
      setSnapshot(snapshotStyleHotkeys());

      try {
        await syncHotkeyCombosToNative();
      } catch (error) {
        // The database replacement already committed in a single transaction,
        // so only the in-memory native sync failed. Surface the error and let
        // the user retry instead of silently reverting SQLite to a stale state.
        reportSaveError(error);
        return;
      }
      if (isCurrent()) dismiss();
    } catch (error) {
      if (String(error).includes("STYLE_HOTKEYS_CHANGED")) {
        const conflictMessage = intl.formatMessage({
          defaultMessage:
            "Your style shortcuts changed in another window. Review them and save again.",
        });
        if (!isCurrent()) {
          reportSaveError(conflictMessage);
          return;
        }
        // Another window saved the group first. Reload what it wrote and
        // re-snapshot, so the user edits the shortcuts that actually exist
        // instead of silently overwriting them on the next save.
        // The dialog presents its own retry state if this refresh fails.
        await recoverStyleConflict({
          error: conflictMessage,
          isCurrent,
          reportSaveError,
          draft: {
            editedToneIds,
            setSnapshot,
            setRows,
            setConflictReloadPending,
            setHasStyleConflict,
          },
        });
        return;
      }
      reportSaveError(error);
    } finally {
      saveInFlight.current = false;
      setIsSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={isSaving ? undefined : close}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <DialogTitle id={`${titleId}-wrapper`}>
        <Box sx={{ display: "flex", alignItems: "flex-start" }}>
          <Box sx={{ flex: 1 }}>
            <span id={titleId}>
              <FormattedMessage defaultMessage="Style hotkeys" />
            </span>
            <Typography
              id={descriptionId}
              variant="body2"
              color="text.secondary"
              sx={{
                mt: 0.5,
                "@media (max-height: 400px)": { display: "none" },
              }}
            >
              <FormattedMessage defaultMessage="Assign a shortcut to select a style directly. Leave a row empty to disable its shortcut." />
            </Typography>
          </Box>
          <IconButton
            size="small"
            aria-label={intl.formatMessage({ defaultMessage: "Close" })}
            onClick={close}
            disabled={isSaving}
            sx={{ ml: 1, mt: -0.5 }}
          >
            <X size={16} strokeWidth={1.9} />
          </IconButton>
        </Box>
      </DialogTitle>
      <DialogContent ref={contentRef} dividers>
        <Stack spacing={1.25}>
          <StyleSaveError message={saveError} feedbackRef={feedbackRef} />
          <Typography
            aria-hidden
            variant="body2"
            color="text.secondary"
            sx={{
              display: "none",
              "@media (max-height: 400px)": { display: "block" },
            }}
          >
            <FormattedMessage defaultMessage="Assign a shortcut to select a style directly. Leave a row empty to disable its shortcut." />
          </Typography>
          <StyleLoadFeedback
            hasLoadError={hasLoadError}
            hasStyleConflict={hasStyleConflict}
            isInitialLoading={isInitialLoading}
            rowCount={rows.length}
            retryLoad={retryLoad}
          />
          {!hasLoadError &&
            !isInitialLoading &&
            rows.map((row, index) => (
              <StyleHotkeyRowView
                key={row.toneId}
                row={row}
                isSaving={isSaving}
                conflictLabels={rowConflictLabels[index] ?? []}
                onUpdateRow={updateRow}
              />
            ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={isSaving}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          variant="contained"
          onClick={() => void save()}
          disabled={
            !isSaving &&
            (isInitialLoading || hasLoadError || conflictReloadPending)
          }
          aria-disabled={isSaving || undefined}
          aria-busy={isSaving || undefined}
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

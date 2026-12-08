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
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { loadTones } from "../../actions/tone.actions";
import { getHotkeyRepo } from "../../repos";
import type { AppState } from "../../state/app.state";
import { produceAppState, useAppStore } from "../../store";
import { applyReplacedStyleHotkeys } from "../../utils/style-hotkey";
import { createId } from "../../utils/id.utils";
import { createLoadedHotkeySyncScope } from "../../utils/hotkey-sync-readiness";
import { getIntl } from "../../i18n/intl";
import { enqueueHotkeyWrite } from "../../utils/hotkey-write-queue";
import { withLocalDataWrite } from "../../utils/local-data-write-gate";
import {
  getHotkeyCombosForAction,
  getSwitchToStyleActionName,
  SWITCH_TO_STYLE_HOTKEY_PREFIX,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { HotKey } from "../common/HotKey";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { shortcutRetryButtonSx } from "../common/shortcut-retry.styles";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { useShortcutRowConflictLabels } from "./shortcut-row-conflicts";
import {
  ShortcutConflictWarning,
  type ShortcutConflictLabel,
} from "./ShortcutConflictWarning";
import { ShortcutGroupConflictAlert } from "./ShortcutGroupConflictAlert";
import { useShortcutConflictRecovery } from "./useShortcutConflictRecovery";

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

const stateWithStyleSnapshot = (
  state: AppState,
  snapshot: Hotkey[],
): AppState => ({
  ...state,
  hotkeyById: Object.fromEntries(snapshot.map((hotkey) => [hotkey.id, hotkey])),
});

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

const useStyleHotkeysLoadState = (
  open: boolean,
  rowCount: number,
  hasHotkeySnapshot: boolean,
) => {
  const tonesStatus = useAppStore((state) => state.tones.status);
  const hotkeysStatus = useAppStore((state) => state.settings.hotkeysStatus);
  const hotkeysLoaded = hotkeysStatus === "success";

  useEffect(() => {
    if (open && rowCount === 0 && tonesStatus === "idle") {
      void loadTones();
    }
  }, [open, rowCount, tonesStatus]);

  useEffect(() => {
    if (open && hotkeysStatus === "idle") void loadHotkeys();
  }, [open, hotkeysStatus]);

  const hasLoadError =
    (tonesStatus === "error" && rowCount === 0) || hotkeysStatus === "error";
  // Existing drafts remain editable during a later refresh. A dialog opened
  // during that refresh must first obtain a complete shortcut snapshot, even
  // when tones were already cached.
  const isInitialLoading =
    !hasLoadError &&
    (!hasHotkeySnapshot ||
      (rowCount === 0 &&
        (tonesStatus === "idle" || tonesStatus === "loading")));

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

const sortedStyleTones = (toneById: AppState["toneById"]) =>
  Object.values(toneById)
    .filter((tone) => !tone.isDeprecated)
    .sort((a, b) => a.sortOrder - b.sortOrder);

const buildDraftRows = (
  tones: Array<{ id: string; name: string }>,
  currentRows: StyleHotkeyRow[],
  editedToneIds: ReadonlySet<string>,
  state: AppState = useAppStore.getState(),
): StyleHotkeyRow[] => {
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
  const isRecordingHotkey = useAppStore((state) => state.isRecordingHotkey);
  const tones = useMemo(() => sortedStyleTones(toneById), [toneById]);
  const [rows, setRows] = useState<StyleHotkeyRow[]>([]);
  // The style group as it was read when the dialog opened. Native compares it
  // against the group it is about to replace, so a shortcut another dialog
  // saved meanwhile is reported instead of being deleted here.
  const [snapshotState, setSnapshotState] = useState<Hotkey[]>([]);
  const snapshotRef = useRef<Hotkey[]>([]);
  const setSnapshot = useCallback((next: Hotkey[]) => {
    snapshotRef.current = next;
    setSnapshotState(next);
  }, []);
  const [isSaving, setIsSaving] = useState(false);
  const [hasHotkeySnapshot, setHasHotkeySnapshot] = useState(false);
  const recoveryPending = useRef(false);
  const saveInFlight = useRef(false);
  const editedToneIds = useRef(new Set<string>());
  const { hasLoadError, isInitialLoading, hotkeysLoaded, retryLoad } =
    useStyleHotkeysLoadState(open, tones.length, hasHotkeySnapshot);

  useEffect(() => {
    if (!open) {
      editedToneIds.current.clear();
      recoveryPending.current = false;
      setHasHotkeySnapshot(false);
      return;
    }
    // A map retained during a refresh is not a complete current snapshot for a
    // newly opened dialog. Do not build a draft from it until loading succeeds.
    if (!hotkeysLoaded || recoveryPending.current) return;
    // A focused recorder is already an edit, even before its first key. Keep
    // its rows and baseline until recording ends, then apply deferred changes.
    if (hasHotkeySnapshot && isRecordingHotkey) return;
    const baseline =
      editedToneIds.current.size === 0
        ? snapshotStyleHotkeys()
        : snapshotRef.current;
    if (editedToneIds.current.size === 0) setSnapshot(baseline);
    const baselineState = stateWithStyleSnapshot(
      useAppStore.getState(),
      baseline,
    );
    setRows((current) =>
      buildDraftRows(tones, current, editedToneIds.current, baselineState),
    );
    setHasHotkeySnapshot(true);
    // Once edited, even newly arrived unedited rows must use the preserved CAS
    // baseline, not a newer optimistic store value that may never reach disk.
  }, [open, tones, hotkeysLoaded, isRecordingHotkey, setSnapshot]);

  const updateRow = (toneId: string, keys: string[]) => {
    editedToneIds.current.add(toneId);
    setRows((current) =>
      current.map((candidate) =>
        candidate.toneId === toneId ? { ...candidate, keys } : candidate,
      ),
    );
  };

  const resetDraft = () => {
    recoveryPending.current = false;
    editedToneIds.current.clear();
    const currentTones = sortedStyleTones(useAppStore.getState().toneById);
    setSnapshot(snapshotStyleHotkeys());
    setRows(buildDraftRows(currentTones, [], editedToneIds.current));
    setHasHotkeySnapshot(true);
  };

  return {
    rows,
    updateRow,
    resetDraft,
    recoveryPending,
    snapshot: snapshotState,
    setSnapshot,
    isSaving,
    setIsSaving,
    saveInFlight,
    hasLoadError,
    isInitialLoading,
    hotkeysLoaded,
    retryLoad,
  };
};

const dismissStyleHotkeys = () => {
  produceAppState((state) => {
    state.settings.styleHotkeysDialogOpen = false;
  });
};

const saveStyleHotkeyDraft = async (
  draft: ReturnType<typeof useStyleHotkeyDraft>,
  hasConflict: boolean,
  markConflict: () => void,
) => {
  const {
    rows,
    snapshot,
    setSnapshot,
    isSaving,
    setIsSaving,
    saveInFlight,
    isInitialLoading,
    hasLoadError,
    recoveryPending,
  } = draft;
  if (
    isSaving ||
    saveInFlight.current ||
    hasConflict ||
    isInitialLoading ||
    hasLoadError ||
    useAppStore.getState().settings.hotkeysStatus !== "success"
  )
    return;
  saveInFlight.current = true;
  setIsSaving(true);
  const syncScope = createLoadedHotkeySyncScope();
  try {
    const state = useAppStore.getState();
    const prefix = SWITCH_TO_STYLE_HOTKEY_PREFIX;
    const existingIdByActionName = new Map(
      snapshot.map((hotkey) => [hotkey.actionName, hotkey.id]),
    );
    // Save can be invoked while a recorder still owns focus, before its
    // deferred tone refresh runs. Preserve the displayed draft and fill newly
    // arrived styles from the same CAS baseline, not an optimistic live map.
    const snapshotState = stateWithStyleSnapshot(state, snapshot);
    const completeRows = buildDraftRows(
      sortedStyleTones(state.toneById),
      rows,
      new Set(rows.map((row) => row.toneId)),
      snapshotState,
    );
    const next = completeRows
      .filter((row) => row.keys.length > 0)
      .map((row): Hotkey => ({
        id: existingIdByActionName.get(row.actionName) ?? createId(),
        actionName: row.actionName,
        keys: row.keys,
      }));

    // Publish inside the write queue so a concurrent list can detect the commit.
    const saved = await withLocalDataWrite((lease) =>
      enqueueHotkeyWrite(async () => {
        const committed = await getHotkeyRepo().replaceStyleHotkeys(
          prefix,
          next,
          lease,
          snapshot,
        );
        produceAppState((state) => {
          applyReplacedStyleHotkeys(state, prefix, committed);
        }, lease);
        return committed;
      }),
    );
    // Activation can fail after commit; retry against the committed group.
    setSnapshot(saved.map((hotkey) => ({ ...hotkey, keys: [...hotkey.keys] })));

    try {
      const activated = await syncHotkeyCombosToNative(
        syncScope.shouldSync,
        syncScope.canContinueLoaded,
      );
      if (!activated && syncScope.hasAuthority()) {
        showErrorSnackbar(
          getIntl().formatMessage({
            defaultMessage:
              "Could not activate the current hotkey. Please try again.",
          }),
        );
        return;
      }
    } catch (error) {
      if (syncScope.hasAuthority()) showErrorSnackbar(error);
      return;
    }
    dismissStyleHotkeys();
  } catch (error) {
    if (String(error).includes("STYLE_HOTKEYS_CHANGED")) {
      recoveryPending.current = true;
      markConflict();
      return;
    }
    showErrorSnackbar(error);
  } finally {
    saveInFlight.current = false;
    setIsSaving(false);
  }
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
        {/* Give the name a readable column before wrapping the recorder onto
            another line. Long user-provided words can still break safely. */}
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

const StyleHotkeyAlerts = ({
  hasConflict,
  reloading,
  reloadFailed,
  reload,
  hasLoadError,
  retryLoad,
}: {
  hasConflict: boolean;
  reloading: boolean;
  reloadFailed: boolean;
  reload: () => Promise<void>;
  hasLoadError: boolean;
  retryLoad: () => void;
}) => {
  if (hasConflict) {
    return (
      <ShortcutGroupConflictAlert
        reloading={reloading}
        reloadFailed={reloadFailed}
        onReload={() => void reload()}
      />
    );
  }
  if (!hasLoadError) return null;
  return (
    <Alert
      severity="error"
      variant="outlined"
      data-testid="style-hotkeys-dialog-error"
      sx={{
        flexWrap: "wrap",
        "& .MuiAlert-message": { flex: "1 1 120px" },
        "& .MuiAlert-action": { ml: "auto" },
      }}
      action={
        <Button
          color="inherit"
          size="small"
          onClick={retryLoad}
          sx={shortcutRetryButtonSx}
        >
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      }
    >
      <FormattedMessage defaultMessage="Failed to load style hotkeys." />
    </Alert>
  );
};

const StyleHotkeyRows = ({
  rows,
  updateRow,
  isSaving,
  hasConflict,
  hasLoadError,
  isInitialLoading,
  rowConflictLabels,
}: {
  rows: StyleHotkeyRow[];
  updateRow: (toneId: string, keys: string[]) => void;
  isSaving: boolean;
  hasConflict: boolean;
  hasLoadError: boolean;
  isInitialLoading: boolean;
  rowConflictLabels: ShortcutConflictLabel[][];
}) => {
  if (isInitialLoading) return <StyleHotkeysDialogSkeleton />;
  if (hasLoadError && !hasConflict) return null;
  if (rows.length === 0) {
    return (
      <Typography
        variant="body2"
        sx={{ color: "text.secondary", py: 2, textAlign: "center" }}
      >
        <FormattedMessage defaultMessage="No writing styles yet. Add a style to give it a shortcut." />
      </Typography>
    );
  }
  return rows.map((row, index) => (
    <StyleHotkeyRowView
      key={row.toneId}
      row={row}
      isSaving={isSaving || hasConflict}
      conflictLabels={rowConflictLabels[index] ?? []}
      onUpdateRow={updateRow}
    />
  ));
};

export const StyleHotkeysDialog = () => {
  const titleId = useId();
  const descriptionId = useId();
  const open = useAppStore((state) => state.settings.styleHotkeysDialogOpen);
  const draft = useStyleHotkeyDraft(open);
  const {
    rows,
    updateRow,
    resetDraft,
    isSaving,
    saveInFlight,
    hasLoadError,
    isInitialLoading,
    hotkeysLoaded,
    retryLoad,
  } = draft;
  const { hasConflict, reloading, reloadFailed, markConflict, reload } =
    useShortcutConflictRecovery(open, "styleHotkeysDialogOpen", resetDraft);
  const intl = useIntl();
  const rowConflictLabels = useShortcutRowConflictLabels(
    rows,
    styleRowKeys,
    styleRowLabel,
    ownsStyleAction,
  );

  const close = () => {
    if (!saveInFlight.current) dismissStyleHotkeys();
  };
  const save = () => saveStyleHotkeyDraft(draft, hasConflict, markConflict);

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
      <DialogContent dividers>
        <Stack spacing={1.25}>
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
          <StyleHotkeyAlerts
            hasConflict={hasConflict}
            reloading={reloading}
            reloadFailed={reloadFailed}
            reload={reload}
            hasLoadError={hasLoadError}
            retryLoad={retryLoad}
          />
          {!hotkeysLoaded && !hasLoadError && !isInitialLoading && (
            <Typography variant="body2" color="text.secondary" role="status">
              <FormattedMessage defaultMessage="Loading shortcuts" />
            </Typography>
          )}
          <StyleHotkeyRows
            rows={rows}
            updateRow={updateRow}
            isSaving={isSaving}
            hasConflict={hasConflict}
            hasLoadError={hasLoadError}
            isInitialLoading={isInitialLoading}
            rowConflictLabels={rowConflictLabels}
          />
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
            isSaving ||
            hasConflict ||
            isInitialLoading ||
            hasLoadError ||
            !hotkeysLoaded
          }
          aria-busy={isSaving || undefined}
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

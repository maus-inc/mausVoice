import { Box, CircularProgress, IconButton, Tooltip } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import { accent, inkVar } from "../../styles/palette";
import { cssTransition, duration, springPop } from "../../styles/motion";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  CheckCircle,
  ChevronDown,
  Copy,
  Download,
  Hourglass,
  Info,
  RotateCcw,
  Send,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useIntl, type IntlShape } from "react-intl";
import { invoke } from "@tauri-apps/api/core";
import { usePrefersReducedMotion } from "../../hooks/reduced-motion.hooks";
import { showErrorSnackbar, showSnackbar } from "../../actions/app.actions";
import {
  scheduleTranscriptionDelete,
  undoTranscriptionDelete,
} from "../../utils/pending-transcription-delete";
import { sendTextToActiveRemoteTarget } from "../../actions/remote-output.actions";
import {
  openRetranscribeDialog,
  openTranscriptionDetailsDialog,
} from "../../actions/transcriptions.actions";
import { useAppStore } from "../../store";
import type { Transcription } from "@maus-inc/types";
import type { ContextMenuItem } from "../common/ContextMenu";
import { getActiveRemoteTarget } from "../../utils/device.utils";
import {
  MenuPopoverBuilder,
  type MenuPopoverItem,
} from "../common/MenuPopover";
import { captureHistoryDeleteFocus } from "./history-delete-focus";
import {
  selectDidRetranscribe,
  selectIsRetranscribing,
  selectTranscription,
} from "./transcription-selectors";
import { OVERLAY_RADIUS } from "../../styles/overlay";

export type TranscriptionQuickActions = {
  copyTextLabel: string;
  copiedLabel: string;
  onCopy: () => Promise<boolean>;
  hasAudio: boolean;
  retranscribeLabel: string;
  isRetranscribing: boolean;
  didRetranscribe: boolean;
  prefersReducedMotion: boolean;
  onRetranscribe: () => void;
};

export type TranscriptionMenuItems = {
  optionsItems: MenuPopoverItem[];
  contextMenuItems: ContextMenuItem[];
  quickActions: TranscriptionQuickActions;
};

const retranscribeLeadingIcon = ({
  isRetranscribing,
  prefersReducedMotion,
  didRetranscribe,
}: {
  isRetranscribing: boolean;
  prefersReducedMotion: boolean;
  didRetranscribe: boolean;
}): ReactNode => {
  if (isRetranscribing && prefersReducedMotion) {
    return (
      <span
        data-testid="retranscribe-hourglass"
        style={{ display: "inline-flex" }}
      >
        <Hourglass size={14} strokeWidth={1.9} aria-hidden />
      </span>
    );
  }
  if (isRetranscribing) {
    return <CircularProgress size={14} color="inherit" aria-hidden />;
  }
  if (didRetranscribe) {
    return (
      <span data-testid="retranscribe-check" style={{ display: "inline-flex" }}>
        <CheckCircle size={14} strokeWidth={1.9} aria-hidden />
      </span>
    );
  }
  return (
    <span data-testid="retranscribe-replay" style={{ display: "inline-flex" }}>
      <RotateCcw size={14} strokeWidth={1.9} aria-hidden />
    </span>
  );
};

type OptionsItemsArgs = {
  intl: IntlShape;
  detailsLabel: string;
  deleteLabel: string;
  canSendToReceiver: boolean;
  receiverName: string | undefined;
  handleExport: () => Promise<void>;
  handleSendToReceiver: () => Promise<void>;
  handleDetailsOpen: () => void;
  handleDeleteTranscript: () => void;
};

const buildSendToReceiverItem = (args: {
  intl: IntlShape;
  receiverName?: string;
  handleSendToReceiver: () => Promise<void>;
}): MenuPopoverItem => {
  const { intl, receiverName, handleSendToReceiver } = args;
  return {
    id: "send",
    kind: "listItem",
    title: intl.formatMessage(
      { defaultMessage: "Send to {name}" },
      { name: receiverName ?? "" },
    ),
    leading: <Send size={16} strokeWidth={1.9} aria-hidden />,
    onClick: ({ close }) => {
      close();
      // The handler self-reports failures via showErrorSnackbar; this is the
      // terminator that keeps rejections audible for anything unexpected
      // (Sonar S6544 / Kilo). Not a silent swallow.
      handleSendToReceiver().catch((error: unknown) => {
        console.error("[mausvoice] send-to-receiver action failed", error);
      });
    },
  };
};

const buildOptionsItems = (args: OptionsItemsArgs): MenuPopoverItem[] => {
  const {
    intl,
    detailsLabel,
    deleteLabel,
    canSendToReceiver,
    handleExport,
    handleDetailsOpen,
    handleDeleteTranscript,
  } = args;
  const items: MenuPopoverItem[] = [
    {
      id: "export",
      kind: "listItem",
      title: intl.formatMessage({ defaultMessage: "Export" }),
      leading: <Download size={16} strokeWidth={1.9} aria-hidden />,
      onClick: ({ close }) => {
        close();
        handleExport().catch((error: unknown) => {
          console.error("[mausvoice] export action failed", error);
        });
      },
    },
  ];
  if (canSendToReceiver) {
    items.push(
      buildSendToReceiverItem({
        intl: args.intl,
        receiverName: args.receiverName,
        handleSendToReceiver: args.handleSendToReceiver,
      }),
    );
  }
  items.push(
    {
      id: "details",
      kind: "listItem",
      title: detailsLabel,
      leading: <Info size={16} strokeWidth={1.9} aria-hidden />,
      onClick: ({ close }) => {
        close();
        handleDetailsOpen();
      },
    },
    { id: "divider", kind: "divider" },
    {
      id: "delete",
      kind: "listItem",
      title: (
        <Box component="span" sx={{ color: "error.main" }}>
          {deleteLabel}
        </Box>
      ),
      leading: (
        <Box
          component="span"
          sx={{ color: "error.main", display: "inline-flex" }}
        >
          <Trash2 size={16} strokeWidth={1.9} aria-hidden />
        </Box>
      ),
      onClick: ({ close }) => {
        close();
        handleDeleteTranscript();
      },
    },
  );
  return items;
};

type ContextMenuItemsArgs = {
  intl: IntlShape;
  id: string;
  copyTextLabel: string;
  detailsLabel: string;
  deleteLabel: string;
  hasAudio: boolean;
  isRetranscribing: boolean;
  handleCopyTranscript: () => Promise<boolean>;
  handleCopyId: () => Promise<boolean>;
  handleDetailsOpen: () => void;
  handleDeleteTranscript: () => void;
};

const buildContextMenuItems = (
  args: ContextMenuItemsArgs,
): ContextMenuItem[] => {
  const {
    intl,
    id,
    copyTextLabel,
    detailsLabel,
    deleteLabel,
    hasAudio,
    isRetranscribing,
    handleCopyTranscript,
    handleCopyId,
    handleDetailsOpen,
    handleDeleteTranscript,
  } = args;
  const items: ContextMenuItem[] = [
    {
      label: copyTextLabel,
      onClick: async () => {
        await handleCopyTranscript();
      },
    },
    {
      label: intl.formatMessage({ defaultMessage: "Copy ID" }),
      onClick: async () => {
        await handleCopyId();
      },
    },
    {
      label: detailsLabel,
      onClick: handleDetailsOpen,
    },
  ];
  if (hasAudio) {
    items.push({
      label: isRetranscribing
        ? intl.formatMessage({ defaultMessage: "Retranscribing audio clip" })
        : intl.formatMessage({ defaultMessage: "Retranscribe" }),
      disabled: isRetranscribing,
      onClick: () => openRetranscribeDialog(id),
    });
  }
  items.push(
    { kind: "divider" },
    {
      label: deleteLabel,
      danger: true,
      onClick: handleDeleteTranscript,
    },
  );
  return items;
};

const copyToClipboard = async (
  text: string,
  intl: IntlShape,
): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    showSnackbar(
      intl.formatMessage({ defaultMessage: "Copied successfully" }),
      {
        mode: "success",
      },
    );
    return true;
  } catch (error) {
    showErrorSnackbar(error);
    return false;
  }
};

const exportTranscription = async (
  id: string,
  intl: IntlShape,
): Promise<void> => {
  try {
    const saved = await invoke<boolean>("export_transcription", { id });
    if (saved) {
      showSnackbar(
        intl.formatMessage({ defaultMessage: "Export saved successfully" }),
        { mode: "success" },
      );
    }
  } catch (error) {
    showErrorSnackbar(error);
  }
};

const sendRecordToReceiver = async (transcriptText: string): Promise<void> => {
  try {
    await sendTextToActiveRemoteTarget(transcriptText);
  } catch (error) {
    showErrorSnackbar(error);
  }
};

const deleteTranscription = ({
  intl,
  transcription,
  id,
}: {
  intl: IntlShape;
  transcription: Transcription | undefined;
  id: string;
}): void => {
  const snapshot = transcription;
  if (!snapshot) {
    return;
  }
  const undoWindowMs = 5000;
  const expiresAt = Date.now() + undoWindowMs;
  const focus = captureHistoryDeleteFocus(id);
  try {
    scheduleTranscriptionDelete(snapshot, undoWindowMs);
  } catch {
    showErrorSnackbar(
      intl.formatMessage({
        defaultMessage: "Failed to schedule delete.",
      }),
    );
    return;
  }
  showSnackbar(
    intl.formatMessage({
      defaultMessage: "Transcript removed. Undo available for 5 seconds.",
    }),
    {
      mode: "success",
      duration: undoWindowMs,
      action: {
        label: intl.formatMessage({ defaultMessage: "Undo" }),
        expiresAt,
        focusOnShow: focus.focusOnShow,
        onFocusReturn: focus.returnFocus,
        onClick: () => {
          if (!undoTranscriptionDelete(id)) {
            showErrorSnackbar(
              intl.formatMessage({
                defaultMessage: "Unable to undo delete.",
              }),
            );
          }
        },
      },
    },
  );
};

const useTranscriptionMenuHandlers = ({
  id,
  intl,
  transcription,
  transcriptText,
}: {
  id: string;
  intl: IntlShape;
  transcription: Transcription | undefined;
  transcriptText: string;
}) => {
  const handleCopyTranscript = useCallback(
    () => copyToClipboard(transcriptText, intl),
    [transcriptText, intl],
  );
  const handleCopyId = useCallback(() => copyToClipboard(id, intl), [id, intl]);
  const handleDetailsOpen = useCallback(() => {
    openTranscriptionDetailsDialog(id);
  }, [id]);
  const handleRetranscribeOpen = useCallback(() => {
    openRetranscribeDialog(id);
  }, [id]);
  const handleExport = useCallback(
    () => exportTranscription(id, intl),
    [id, intl],
  );
  const handleSendToReceiver = useCallback(
    () => sendRecordToReceiver(transcriptText),
    [transcriptText],
  );
  const handleDeleteTranscript = useCallback(
    () => deleteTranscription({ intl, transcription, id }),
    [intl, transcription, id],
  );
  return {
    handleCopyTranscript,
    handleCopyId,
    handleDetailsOpen,
    handleRetranscribeOpen,
    handleExport,
    handleSendToReceiver,
    handleDeleteTranscript,
  };
};

/**
 * Builds the top-right action pill (direct Copy + conditional Retranscribe
 * icon buttons alongside the overflow chevron menu) and the right-click
 * context menu from a single set of handlers so the card actions never drift.
 * Retranscribe is offered only when the row kept its audio snapshot.
 */
export const useTranscriptionMenuItems = (
  id: string,
): TranscriptionMenuItems => {
  const intl = useIntl();
  const prefersReducedMotion = usePrefersReducedMotion();
  const transcription = useAppStore(selectTranscription(id));
  const isRetranscribing = useAppStore(selectIsRetranscribing(id));
  const didRetranscribe = useAppStore(selectDidRetranscribe(id));
  const activeRemoteTarget = useAppStore(getActiveRemoteTarget);

  const transcriptText = transcription?.transcript ?? "";
  const hasAudio = Boolean(transcription?.audio);
  const isRemoteTranscript = transcription?.remoteStatus === "received";
  const receiverName = activeRemoteTarget?.name;
  const canSendToReceiver = !isRemoteTranscript && receiverName !== undefined;

  const {
    handleCopyTranscript,
    handleCopyId,
    handleDetailsOpen,
    handleRetranscribeOpen,
    handleExport,
    handleSendToReceiver,
    handleDeleteTranscript,
  } = useTranscriptionMenuHandlers({ id, intl, transcription, transcriptText });

  const copyTextLabel = intl.formatMessage({ defaultMessage: "Copy text" });
  const copiedLabel = intl.formatMessage({
    defaultMessage: "Copied successfully",
  });
  const detailsLabel = intl.formatMessage({
    defaultMessage: "Transcription Details",
  });
  const retranscribeLabel = isRetranscribing
    ? intl.formatMessage({ defaultMessage: "Retranscribing audio clip" })
    : intl.formatMessage({ defaultMessage: "Retranscribe" });
  const deleteLabel = intl.formatMessage({ defaultMessage: "Delete" });

  const optionsItems = useMemo<MenuPopoverItem[]>(
    () =>
      buildOptionsItems({
        intl,
        detailsLabel,
        deleteLabel,
        canSendToReceiver,
        receiverName,
        handleExport,
        handleSendToReceiver,
        handleDetailsOpen,
        handleDeleteTranscript,
      }),
    [
      intl,
      detailsLabel,
      deleteLabel,
      canSendToReceiver,
      receiverName,
      handleExport,
      handleSendToReceiver,
      handleDetailsOpen,
      handleDeleteTranscript,
    ],
  );

  const contextMenuItems = useMemo<ContextMenuItem[]>(
    () =>
      buildContextMenuItems({
        intl,
        id,
        copyTextLabel,
        detailsLabel,
        deleteLabel,
        hasAudio,
        isRetranscribing,
        handleCopyTranscript,
        handleCopyId,
        handleDetailsOpen,
        handleDeleteTranscript,
      }),
    [
      intl,
      id,
      copyTextLabel,
      detailsLabel,
      deleteLabel,
      hasAudio,
      isRetranscribing,
      handleCopyTranscript,
      handleCopyId,
      handleDetailsOpen,
      handleDeleteTranscript,
    ],
  );

  const quickActions = useMemo<TranscriptionQuickActions>(
    () => ({
      copyTextLabel,
      copiedLabel,
      onCopy: handleCopyTranscript,
      hasAudio,
      retranscribeLabel,
      isRetranscribing,
      didRetranscribe,
      prefersReducedMotion,
      onRetranscribe: handleRetranscribeOpen,
    }),
    [
      copyTextLabel,
      copiedLabel,
      handleCopyTranscript,
      hasAudio,
      retranscribeLabel,
      isRetranscribing,
      didRetranscribe,
      prefersReducedMotion,
      handleRetranscribeOpen,
    ],
  );

  return { optionsItems, contextMenuItems, quickActions };
};

const pillActionButtonSx = (theme: Theme) => ({
  width: 24,
  height: 24,
  p: 0,
  borderRadius: OVERLAY_RADIUS.pill,
  color: inkVar(0.76),
  transition: `${cssTransition("background-color")}, ${cssTransition("color")}, ${cssTransition("transform", duration.instant)}`,
  "&:hover": {
    backgroundColor: theme.vars?.palette.level3,
    color: inkVar(1),
  },
  "&:active": {
    transform: "scale(0.94)",
    backgroundColor: theme.vars?.palette.level3,
  },
  "&.Mui-disabled": {
    color: inkVar(0.32),
  },
  "&.Mui-focusVisible": {
    outline: "2px solid",
    outlineColor: accent.light.main,
    outlineOffset: "2px",
  },
  ...theme.applyStyles("dark", {
    color: inkVar(0.82),
    "&:hover": {
      color: inkVar(1),
    },
    "&.Mui-disabled": {
      color: inkVar(0.32),
    },
    "&.Mui-focusVisible": {
      outlineColor: accent.dark.main,
    },
  }),
});

const pillChevronButtonSx = (theme: Theme) => ({
  height: 26,
  minWidth: 28,
  width: 28,
  pl: "5px",
  pr: "7px",
  py: 0,
  borderTopLeftRadius: 0,
  borderBottomLeftRadius: 0,
  borderTopRightRadius: OVERLAY_RADIUS.pill,
  borderBottomRightRadius: OVERLAY_RADIUS.pill,
  color: inkVar(0.76),
  transition: `${cssTransition("background-color")}, ${cssTransition("color")}`,
  "& > span": {
    display: "inline-flex",
    transition: cssTransition("transform", duration.instant),
  },
  "&:hover, &[aria-expanded='true']": {
    backgroundColor: theme.vars?.palette.level3,
    color: inkVar(1),
  },
  "&:active": {
    backgroundColor: theme.vars?.palette.level3,
    "& > span": {
      transform: "scale(0.92)",
    },
  },
  "&.Mui-disabled": {
    color: inkVar(0.32),
  },
  "&.Mui-focusVisible": {
    outline: "2px solid",
    outlineColor: accent.light.main,
    outlineOffset: "2px",
  },
  ...theme.applyStyles("dark", {
    color: inkVar(0.82),
    "&:hover, &[aria-expanded='true']": {
      backgroundColor: theme.vars?.palette.level3,
      color: inkVar(1),
    },
    "&:active": {
      backgroundColor: theme.vars?.palette.level3,
    },
    "&.Mui-disabled": {
      color: inkVar(0.32),
    },
    "&.Mui-focusVisible": {
      outlineColor: accent.dark.main,
    },
  }),
});

const stopMouseDown = (event: React.MouseEvent<HTMLElement>) => {
  event.stopPropagation();
};

const clearCopyTimer = (
  timerRef: React.RefObject<ReturnType<typeof setTimeout> | null>,
) => {
  if (timerRef.current !== null) {
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }
};

const CopyActionIcon = ({
  copied,
  prefersReducedMotion,
}: {
  copied: boolean;
  prefersReducedMotion: boolean;
}) => (
  <AnimatePresence mode="popLayout" initial={false}>
    <motion.span
      key={copied ? "check" : "copy"}
      initial={
        prefersReducedMotion
          ? false
          : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
      }
      animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
      exit={
        prefersReducedMotion
          ? undefined
          : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
      }
      transition={springPop}
      style={{ display: "inline-flex" }}
    >
      {copied ? (
        <Check
          size={14}
          strokeWidth={1.9}
          color="var(--app-palette-success-main)"
          aria-hidden
        />
      ) : (
        <Copy size={14} strokeWidth={1.9} aria-hidden />
      )}
    </motion.span>
  </AnimatePresence>
);

// Keep a focused action's label visible even when a mouse passes over and
// leaves it. The wrapper also lets disabled actions retain pointer help.
const HistoryActionTooltip = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      title={title}
      placement="top"
      open={open}
      onOpen={() => setOpen(true)}
      onClose={(event) => {
        if (
          event.type === "mouseleave" &&
          anchorRef.current?.contains(document.activeElement)
        )
          return;
        setOpen(false);
      }}
    >
      <span ref={anchorRef} style={{ display: "inline-flex" }}>
        {children}
      </span>
    </Tooltip>
  );
};

const CopyActionButton = ({
  copyTextLabel,
  copiedLabel,
  onCopy,
  prefersReducedMotion,
}: {
  copyTextLabel: string;
  copiedLabel: string;
  onCopy: () => Promise<boolean>;
  prefersReducedMotion: boolean;
}) => {
  const [copied, setCopied] = useState(false);
  const mountedRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCopyTimer(timerRef);
    };
  }, []);

  const handleClick = () => {
    clearCopyTimer(timerRef);
    onCopy()
      .then((ok) => {
        if (!mountedRef.current || !ok) return;
        setCopied(true);
        timerRef.current = setTimeout(() => {
          if (mountedRef.current) setCopied(false);
        }, 1800);
      })
      .catch((error: unknown) => {
        console.error("[mausvoice] copy transcript action failed", error);
      });
  };

  return (
    <HistoryActionTooltip title={copied ? copiedLabel : copyTextLabel}>
      <IconButton
        size="small"
        aria-label={copyTextLabel}
        onMouseDown={stopMouseDown}
        onClick={handleClick}
        sx={pillActionButtonSx}
      >
        <CopyActionIcon
          copied={copied}
          prefersReducedMotion={prefersReducedMotion}
        />
      </IconButton>
    </HistoryActionTooltip>
  );
};

export const TranscriptionOptionsMenu = ({
  items,
  quickActions,
  onOpenChange,
}: {
  items: MenuPopoverItem[];
  quickActions: TranscriptionQuickActions;
  onOpenChange?: (isOpen: boolean) => void;
}) => {
  const intl = useIntl();
  const optionsLabel = intl.formatMessage({ defaultMessage: "Options" });
  return (
    <Box
      sx={(theme) => ({
        display: "inline-flex",
        alignItems: "center",
        flexShrink: 0,
        height: 26,
        pl: "1px",
        pr: 0,
        borderRadius: OVERLAY_RADIUS.pill,
        backgroundColor: theme.vars?.palette.level2,
      })}
    >
      <Box sx={{ display: "inline-flex", alignItems: "center", gap: "2px" }}>
        <CopyActionButton
          copyTextLabel={quickActions.copyTextLabel}
          copiedLabel={quickActions.copiedLabel}
          onCopy={quickActions.onCopy}
          prefersReducedMotion={quickActions.prefersReducedMotion}
        />
        {quickActions.hasAudio ? (
          <HistoryActionTooltip title={quickActions.retranscribeLabel}>
            <IconButton
              size="small"
              aria-label={quickActions.retranscribeLabel}
              aria-busy={quickActions.isRetranscribing || undefined}
              disabled={quickActions.isRetranscribing}
              onMouseDown={stopMouseDown}
              onClick={quickActions.onRetranscribe}
              sx={pillActionButtonSx}
            >
              {retranscribeLeadingIcon({
                isRetranscribing: quickActions.isRetranscribing,
                prefersReducedMotion: quickActions.prefersReducedMotion,
                didRetranscribe: quickActions.didRetranscribe,
              })}
            </IconButton>
          </HistoryActionTooltip>
        ) : null}
      </Box>
      <Box
        aria-hidden
        component="span"
        sx={(theme) => ({
          width: "1px",
          height: 12,
          ml: "3px",
          mr: 0,
          flexShrink: 0,
          backgroundColor: inkVar(0.18),
          ...theme.applyStyles("dark", {
            backgroundColor: inkVar(0.2),
          }),
        })}
      />
      <MenuPopoverBuilder
        items={items}
        compactViewportFallback
        onOpenChange={onOpenChange}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        {({ ref, open, isOpen, close }) => (
          <HistoryActionTooltip title={isOpen ? "" : optionsLabel}>
            <IconButton
              ref={ref}
              size="small"
              aria-label={optionsLabel}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onMouseDown={stopMouseDown}
              onClick={(event) => {
                if (isOpen) {
                  close();
                } else {
                  open(event);
                }
              }}
              sx={pillChevronButtonSx}
            >
              <span>
                <ChevronDown
                  size={14}
                  strokeWidth={1.9}
                  aria-hidden
                  style={{
                    transform: isOpen ? "rotate(180deg)" : "none",
                    transition: cssTransition("transform"),
                  }}
                />
              </span>
            </IconButton>
          </HistoryActionTooltip>
        )}
      </MenuPopoverBuilder>
    </Box>
  );
};

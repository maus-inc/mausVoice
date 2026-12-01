import { Box, Button, CircularProgress } from "@mui/material";
import {
  CheckCircle,
  Copy,
  Download,
  Ellipsis,
  Hourglass,
  Info,
  RotateCcw,
  Send,
  Trash2,
} from "lucide-react";
import { useCallback, useMemo, type ReactNode } from "react";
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

export type TranscriptionMenuItems = {
  optionsItems: MenuPopoverItem[];
  contextMenuItems: ContextMenuItem[];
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
      <span data-testid="retranscribe-hourglass">
        <Hourglass size={16} strokeWidth={1.9} aria-hidden />
      </span>
    );
  }
  if (isRetranscribing) {
    return <CircularProgress size={16} color="inherit" aria-hidden />;
  }
  if (didRetranscribe) {
    return (
      <span data-testid="retranscribe-check">
        <CheckCircle size={16} strokeWidth={1.9} aria-hidden />
      </span>
    );
  }
  return (
    <span data-testid="retranscribe-replay">
      <RotateCcw size={16} strokeWidth={1.9} aria-hidden />
    </span>
  );
};

type OptionsItemsArgs = {
  intl: IntlShape;
  id: string;
  copyTextLabel: string;
  detailsLabel: string;
  deleteLabel: string;
  retranscribeLabel: string;
  hasAudio: boolean;
  canSendToReceiver: boolean;
  receiverName: string | undefined;
  isRetranscribing: boolean;
  didRetranscribe: boolean;
  prefersReducedMotion: boolean;
  handleCopyTranscript: () => Promise<void>;
  handleExport: () => Promise<void>;
  handleSendToReceiver: () => Promise<void>;
  handleDetailsOpen: () => void;
  handleDeleteTranscript: () => void;
};

const buildOptionsItems = (args: OptionsItemsArgs): MenuPopoverItem[] => {
  const {
    intl,
    id,
    copyTextLabel,
    detailsLabel,
    deleteLabel,
    retranscribeLabel,
    hasAudio,
    canSendToReceiver,
    receiverName,
    isRetranscribing,
    didRetranscribe,
    prefersReducedMotion,
    handleCopyTranscript,
    handleExport,
    handleSendToReceiver,
    handleDetailsOpen,
    handleDeleteTranscript,
  } = args;
  const items: MenuPopoverItem[] = [
    {
      id: "copy",
      kind: "listItem",
      title: copyTextLabel,
      leading: <Copy size={16} strokeWidth={1.9} aria-hidden />,
      onClick: ({ close }) => {
        close();
        void handleCopyTranscript();
      },
    },
    {
      id: "export",
      kind: "listItem",
      title: intl.formatMessage({ defaultMessage: "Export" }),
      leading: <Download size={16} strokeWidth={1.9} aria-hidden />,
      onClick: ({ close }) => {
        close();
        void handleExport();
      },
    },
  ];
  if (hasAudio) {
    items.push({
      id: "retranscribe",
      kind: "listItem",
      title: retranscribeLabel,
      leading: retranscribeLeadingIcon({
        isRetranscribing,
        prefersReducedMotion,
        didRetranscribe,
      }),
      disabled: isRetranscribing,
      onClick: ({ close }) => {
        close();
        openRetranscribeDialog(id);
      },
    });
  }
  if (canSendToReceiver) {
    items.push({
      id: "send",
      kind: "listItem",
      title: intl.formatMessage(
        { defaultMessage: "Send to {name}" },
        { name: receiverName ?? "" },
      ),
      leading: <Send size={16} strokeWidth={1.9} aria-hidden />,
      onClick: ({ close }) => {
        close();
        void handleSendToReceiver();
      },
    });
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
  handleCopyTranscript: () => Promise<void>;
  handleCopyId: () => Promise<void>;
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
      onClick: () => void handleCopyTranscript(),
    },
    {
      label: intl.formatMessage({ defaultMessage: "Copy ID" }),
      onClick: () => void handleCopyId(),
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
): Promise<void> => {
  try {
    await navigator.clipboard.writeText(text);
    showSnackbar(
      intl.formatMessage({ defaultMessage: "Copied successfully" }),
      {
        mode: "success",
      },
    );
  } catch (error) {
    showErrorSnackbar(error);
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
    handleExport,
    handleSendToReceiver,
    handleDeleteTranscript,
  };
};

/**
 * Builds the two action menus for one transcription record from a single set
 * of handlers, so the visible Options menu (top-right of the card) and the
 * right-click context menu can never drift apart on what a record supports.
 * Retranscribe is offered only when the row kept its audio snapshot. The
 * context menu additionally keeps the Copy ID diagnostic verb; the Options
 * menu stays at the verbs a person records need.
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
    handleExport,
    handleSendToReceiver,
    handleDeleteTranscript,
  } = useTranscriptionMenuHandlers({ id, intl, transcription, transcriptText });

  const copyTextLabel = intl.formatMessage({ defaultMessage: "Copy text" });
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
        id,
        copyTextLabel,
        detailsLabel,
        deleteLabel,
        retranscribeLabel,
        hasAudio,
        canSendToReceiver,
        receiverName,
        isRetranscribing,
        didRetranscribe,
        prefersReducedMotion,
        handleCopyTranscript,
        handleExport,
        handleSendToReceiver,
        handleDetailsOpen,
        handleDeleteTranscript,
      }),
    [
      intl,
      id,
      copyTextLabel,
      detailsLabel,
      deleteLabel,
      retranscribeLabel,
      hasAudio,
      canSendToReceiver,
      receiverName,
      isRetranscribing,
      didRetranscribe,
      prefersReducedMotion,
      handleCopyTranscript,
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

  return { optionsItems, contextMenuItems };
};

export const TranscriptionOptionsMenu = ({
  items,
}: {
  items: MenuPopoverItem[];
}) => {
  const intl = useIntl();
  return (
    <MenuPopoverBuilder
      items={items}
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
      transformOrigin={{ vertical: "top", horizontal: "right" }}
    >
      {({ ref, open, isOpen, close }) => (
        <Button
          ref={ref}
          variant="outlined"
          size="small"
          aria-haspopup="menu"
          aria-expanded={isOpen}
          onMouseDown={(event) => {
            event.stopPropagation();
          }}
          onClick={(event) => {
            if (isOpen) {
              close();
            } else {
              open(event);
            }
          }}
          startIcon={<Ellipsis size={16} strokeWidth={1.9} aria-hidden />}
          sx={{
            textTransform: "none",
            borderRadius: 999,
            flexShrink: 0,
            ml: "auto",
          }}
        >
          {intl.formatMessage({ defaultMessage: "Options" })}
        </Button>
      )}
    </MenuPopoverBuilder>
  );
};

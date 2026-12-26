import {
  useCallback,
  useMemo,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Button, Stack } from "@mui/material";
import { useIntl } from "react-intl";
import { showErrorSnackbar, showSnackbar } from "../../actions/app.actions";
import {
  editAndResend,
  laterMessagesHaveToolActivity,
} from "../../actions/chat.actions";
import { getPendingPasteReview } from "../../actions/pending-paste-review.actions";
import {
  cssTransition,
  duration,
  useNoHoverPointer,
} from "../../styles/motion";
import { getLogger } from "../../utils/log.utils";
import { useAppStore } from "../../store";
import {
  isEditableTarget,
  useContextMenu,
  type ContextMenuItem,
} from "../common/ContextMenu";
import { PendingPasteReviewBubble } from "./PendingPasteReviewBubble";
import { ToolResultPart, useMessageParts } from "./ChatMessageParts";
import {
  ChatMessageContent,
  MessageEditForm,
  shouldRenderMessage,
} from "./ChatMessageContent";

/**
 * Visible per-message actions.
 *
 * These used to live only in the right-click menu, which made them
 * undiscoverable and unreachable without a pointer. The context menu is kept
 * for the same actions, but this row is the primary affordance: it appears on
 * hover, on keyboard focus, and at rest under `noHoverQuery` so a touch device
 * is not left with an invisible control.
 */
const MessageActions = ({
  items,
  visible,
  isMe,
}: {
  items: ReadonlyArray<{ key: string; label: string; run: () => void }>;
  visible: boolean;
  isMe: boolean;
}) => {
  const noHover = useNoHoverPointer();
  return (
    <Stack
      direction="row"
      spacing={0.25}
      sx={{
        mt: 0.5,
        justifyContent: isMe ? "flex-end" : "flex-start",
        // Faded, never hidden. `visibility: hidden` removes the element's hit
        // box, which makes the row impossible to hover, impossible to focus,
        // and invisible to assistive technology. Fading keeps the row laid out
        // and focusable; only the pointer path is closed while it is idle.
        opacity: visible || noHover ? 1 : 0,
        pointerEvents: visible || noHover ? "auto" : "none",
        transition: cssTransition("opacity", duration.instant),
      }}
    >
      {items.map((item) => (
        <Button
          key={item.key}
          size="small"
          variant="text"
          sx={{ minWidth: 0, px: 0.75, py: 0.25, color: "text.secondary" }}
          onClick={item.run}
        >
          {item.label}
        </Button>
      ))}
    </Stack>
  );
};

type ChatMessageBubbleProps = { id: string };

const useMessageActionList = ({
  content,
  role,
  onEdit,
}: {
  content: string;
  role: string | undefined;
  onEdit: () => void;
}) => {
  const intl = useIntl();
  const copyAction = useMemo(() => {
    if (!content.trim()) return null;
    return async () => {
      try {
        await navigator.clipboard.writeText(content);
        showSnackbar(
          intl.formatMessage({ defaultMessage: "Copied successfully" }),
          { mode: "success" },
        );
      } catch (error) {
        showErrorSnackbar(error);
      }
    };
  }, [content, intl]);

  const actions = useMemo(
    () =>
      [
        copyAction
          ? {
              key: "copy",
              label: intl.formatMessage({ defaultMessage: "Copy message" }),
              run: copyAction,
            }
          : null,
        role === "user"
          ? {
              key: "edit",
              label: intl.formatMessage({ defaultMessage: "Edit and resend" }),
              run: onEdit,
            }
          : null,
      ].filter((item): item is NonNullable<typeof item> => item !== null),
    [copyAction, intl, role, onEdit],
  );

  const contextMenuItems = useMemo<ContextMenuItem[]>(
    () =>
      actions.map((action) => ({
        label: action.label,
        onClick: () => void action.run(),
      })),
    [actions],
  );

  return { actions, contextMenuItems };
};

const shouldShowActions = (editing: boolean, actionCount: number): boolean =>
  !editing && actionCount > 0;

const useMessageEditor = ({
  messageId,
  content,
  conversationId,
}: {
  messageId: string;
  content: string;
  conversationId: string | undefined;
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmDrop, setConfirmDrop] = useState(false);

  const startEdit = useCallback(() => {
    setDraft(content);
    setConfirmDrop(false);
    setEditing(true);
  }, [content]);

  const changeDraft = useCallback((value: string) => {
    setDraft(value);
    setConfirmDrop(false);
  }, []);

  const saveEdit = () => {
    const text = draft.trim();
    if (!text || !conversationId) return;
    if (
      !confirmDrop &&
      laterMessagesHaveToolActivity(conversationId, messageId)
    ) {
      setConfirmDrop(true);
      return;
    }
    setEditing(false);
    setConfirmDrop(false);
    void editAndResend(conversationId, messageId, text).catch((error) => {
      // The edit already left the UI; surface the failure instead of a silent
      // rejection, and reopen the editor so the text is not lost.
      getLogger().error("Failed to edit and resend message");
      showErrorSnackbar(error);
      setDraft(text);
      setEditing(true);
    });
  };

  const cancelEdit = useCallback(() => {
    setEditing(false);
    setConfirmDrop(false);
  }, []);

  return {
    editing,
    draft,
    changeDraft,
    confirmDrop,
    startEdit,
    saveEdit,
    cancelEdit,
  };
};

const MessageActionsSlot = ({
  show,
  ...props
}: { show: boolean } & ComponentProps<typeof MessageActions>) =>
  show ? <MessageActions {...props} /> : null;

export const ChatMessageBubble = ({ id }: ChatMessageBubbleProps) => {
  const intl = useIntl();
  const ctxMenu = useContextMenu();
  const { message, parts, permissions, canRetry } = useMessageParts(id);
  const isStreaming = useAppStore((s) => Boolean(s.streamingMessageById[id]));
  const {
    editing,
    draft,
    changeDraft,
    confirmDrop,
    startEdit,
    saveEdit,
    cancelEdit,
  } = useMessageEditor({
    messageId: id,
    content: message?.content ?? "",
    conversationId: message?.conversationId,
  });

  const { actions, contextMenuItems } = useMessageActionList({
    content: message?.content ?? "",
    role: message?.role,
    onEdit: startEdit,
  });

  // Both affordances read from one list, so they cannot drift apart.
  // Hover and focus are tracked on the bubble, not on the action row. An idle
  // row has no pointer events, so a handler attached to it could never fire;
  // the bubble is always a hit target.
  const [actionsVisible, setActionsVisible] = useState(false);
  // The row would fight the open editor for the same space, and an empty
  // message has nothing to copy or resend.
  const showActions = shouldShowActions(editing, actions.length);

  if (!message) {
    return null;
  }

  const onlyPart = parts.length === 1 ? parts[0] : undefined;
  if (onlyPart?.kind === "tool-result") {
    return <ToolResultPart part={onlyPart} />;
  }

  // The saved Paste review owns its whole row: it is stored as an empty system
  // message, so both the empty-message guards below and the generic content
  // renderer would leave it invisible. Routed ahead of both, and before the
  // context menu, which offers nothing meaningful for a message the user cannot
  // edit and whose content is empty.
  const pendingPasteReview = getPendingPasteReview(message.metadata);
  if (pendingPasteReview) {
    return <PendingPasteReviewBubble message={message} />;
  }

  if (!shouldRenderMessage(message, parts, isStreaming, canRetry)) return null;

  const handleContextMenu = (event: ReactMouseEvent) => {
    // Yield right-clicks on editable text to the provider's clipboard menu.
    if (isEditableTarget(event.target)) return;
    if (contextMenuItems.length === 0) return;
    ctxMenu.handleContextMenu(
      event.nativeEvent,
      contextMenuItems,
      intl.formatMessage({ defaultMessage: "Context menu" }),
    );
  };

  const editor = editing ? (
    <MessageEditForm
      draft={draft}
      confirmDrop={confirmDrop}
      onChange={changeDraft}
      onCancel={cancelEdit}
      onSave={saveEdit}
    />
  ) : null;

  return (
    <Stack
      sx={{ minWidth: 0 }}
      onMouseEnter={() => setActionsVisible(true)}
      onMouseLeave={() => setActionsVisible(false)}
      onFocus={() => setActionsVisible(true)}
      onBlur={() => setActionsVisible(false)}
      onContextMenu={handleContextMenu}
    >
      <ChatMessageContent
        parts={parts}
        permissions={permissions}
        isStreaming={isStreaming}
        isMe={message.role === "user"}
        canRetry={canRetry}
        conversationId={message.conversationId}
        editor={editor}
      />
      <MessageActionsSlot
        show={showActions}
        items={actions}
        visible={actionsVisible}
        isMe={message.role === "user"}
      />
      {ctxMenu.renderMenu()}
    </Stack>
  );
};

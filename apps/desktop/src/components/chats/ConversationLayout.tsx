import { ArrowDownwardRounded } from "@mui/icons-material";
import { Box, Button, Chip, Stack } from "@mui/material";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { loadChatMessages, sendChatMessage } from "../../actions/chat.actions";
import { useAppStore } from "../../store";
import { getLogger } from "../../utils/log.utils";
import { FadingScrollArea } from "../common/FadingScrollArea";
import { ListLoadErrorState } from "../common/ListLoadErrorState";
import { StateMessage } from "../common/StateMessage";
import { EmptyStateArt } from "../common/empty-state-art";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import {
  TIP_STACK_INSET_GAP,
  TIP_STACK_LIFT_VAR,
} from "../../styles/tip-stack-inset";
import { usePublishedCssLength } from "../../styles/use-published-css-length";
import { AgentLiveAnnouncer } from "./AgentLiveAnnouncer";
import { ChatMessageBubble } from "./ChatMessageBubble";
import { ChatPromptBox } from "./ChatPromptBox";
import { ToolPermissionCard } from "./ToolPermissionCard";

type ConversationLayoutProps = {
  conversationId: string;
  compact?: boolean;
};

const MESSAGE_SKELETON_ROWS = [
  {
    id: "user-prompt",
    align: "flex-end",
    width: "42%",
    secondLineWidth: null,
  },
  {
    id: "assistant-reply",
    align: "flex-start",
    width: "68%",
    secondLineWidth: "48%",
  },
  {
    id: "user-followup",
    align: "flex-end",
    width: "36%",
    secondLineWidth: null,
  },
] as const;

const ConversationMessagesSkeleton = ({ label }: { label: string }) => {
  const barSx = useSkeletonBarSx();
  return (
    <Stack
      role="status"
      aria-busy="true"
      aria-label={label}
      data-testid="conversation-messages-skeleton"
      spacing={1.5}
      sx={{ py: 2, minWidth: 0 }}
    >
      {MESSAGE_SKELETON_ROWS.map((row) => (
        <Stack
          key={row.id}
          spacing={0.75}
          sx={{
            alignSelf: row.align,
            width: row.width,
            maxWidth: 420,
            px: 2,
            py: 1.25,
            borderRadius: 2,
            bgcolor: "action.hover",
          }}
        >
          <Box sx={{ ...barSx, width: "100%", height: 12 }} />
          {row.secondLineWidth ? (
            <Box sx={{ ...barSx, width: row.secondLineWidth, height: 12 }} />
          ) : null}
        </Stack>
      ))}
    </Stack>
  );
};

const AUTO_SCROLL_THRESHOLD_PX = 32;

const isNearBottom = (node: HTMLDivElement) =>
  node.scrollHeight - node.clientHeight - node.scrollTop <=
  AUTO_SCROLL_THRESHOLD_PX;

const useStickToBottom = ({
  conversationId,
  messageCount,
}: {
  conversationId: string;
  messageCount: number;
}) => {
  const [stuck, setStuck] = useState(true);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const shouldStickToBottomRef = useRef(true);

  const scrollToBottom = useCallback(() => {
    const node = scrollViewportRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, []);

  const handleScroll = useCallback(() => {
    const node = scrollViewportRef.current;
    if (!node) return;
    shouldStickToBottomRef.current = isNearBottom(node);
    setStuck(shouldStickToBottomRef.current);
  }, []);

  useEffect(() => {
    shouldStickToBottomRef.current = true;
    const frameId = requestAnimationFrame(scrollToBottom);
    return () => cancelAnimationFrame(frameId);
  }, [conversationId, scrollToBottom]);

  useEffect(() => {
    if (shouldStickToBottomRef.current) {
      scrollToBottom();
    }
  }, [messageCount, scrollToBottom]);

  useEffect(() => {
    const contentNode = contentRef.current;
    const viewportNode = scrollViewportRef.current;
    if (!contentNode || !viewportNode || typeof ResizeObserver === "undefined")
      return;

    const observer = new ResizeObserver(() => {
      if (shouldStickToBottomRef.current) {
        requestAnimationFrame(scrollToBottom);
      }
    });

    observer.observe(contentNode);
    observer.observe(viewportNode);

    return () => observer.disconnect();
  }, [conversationId, scrollToBottom]);

  return {
    stuck,
    scrollViewportRef,
    contentRef,
    handleScroll,
    scrollToBottom,
    pinToBottom: () => {
      shouldStickToBottomRef.current = true;
      setStuck(true);
    },
  };
};

const ConversationZeroMessagesView = ({
  conversationId,
  messageLoadStatus,
  intl,
  onPrompt,
}: {
  conversationId: string;
  messageLoadStatus: "idle" | "loading" | "success" | "error" | undefined;
  intl: ReturnType<typeof useIntl>;
  onPrompt: (text: string) => Promise<void>;
}) => {
  if (messageLoadStatus === "loading") {
    return (
      <ConversationMessagesSkeleton
        label={intl.formatMessage({ defaultMessage: "Loading messages" })}
      />
    );
  }

  if (messageLoadStatus === "error") {
    return (
      <Box
        sx={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <ListLoadErrorState
          title={<FormattedMessage defaultMessage="Couldn't load messages." />}
          onRetry={() =>
            void loadChatMessages(conversationId).catch(showErrorSnackbar)
          }
        />
      </Box>
    );
  }

  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <StateMessage
        art={<EmptyStateArt variant="chat" />}
        title={<FormattedMessage defaultMessage="No messages yet" />}
        sx={{ maxWidth: 420 }}
        action={
          <Stack
            direction="row"
            spacing={1}
            sx={{ flexWrap: "wrap", justifyContent: "center" }}
          >
            <Chip
              label={
                <FormattedMessage defaultMessage="Polish my last dictation" />
              }
              variant="outlined"
              clickable
              onClick={() =>
                void onPrompt(
                  intl.formatMessage({
                    defaultMessage: "Polish my last dictation",
                  }),
                )
              }
            />
            <Chip
              label={<FormattedMessage defaultMessage="Fix the grammar" />}
              variant="outlined"
              clickable
              onClick={() =>
                void onPrompt(
                  intl.formatMessage({
                    defaultMessage: "Fix the grammar in my last dictation.",
                  }),
                )
              }
            />
            <Chip
              label={<FormattedMessage defaultMessage="Summarize it briefly" />}
              variant="outlined"
              clickable
              onClick={() =>
                void onPrompt(
                  intl.formatMessage({
                    defaultMessage: "Summarize my last dictation briefly.",
                  }),
                )
              }
            />
          </Stack>
        }
      />
    </Box>
  );
};

export const ConversationLayout = ({
  conversationId,
  compact = false,
}: ConversationLayoutProps) => {
  const intl = useIntl();
  const messageIds = useAppStore(
    (s) => s.chatMessageIdsByConversationId[conversationId] ?? [],
  );
  const messageLoadStatus = useAppStore(
    (s) => s.chat.messageLoadStatusByConversationId?.[conversationId],
  );
  const latestMessage = useAppStore((s) => {
    const ids = s.chatMessageIdsByConversationId[conversationId];
    const latestId = ids?.[ids.length - 1];
    return latestId ? s.chatMessageById[latestId] : undefined;
  });
  const toolPermissions = useAppStore((s) => s.toolPermissionById);
  const agentRunning = useAppStore((s) => {
    const status = s.agentStateByConversationId?.[conversationId]?.status;
    return status === "calling-llm" || status === "processing-tools";
  });
  const conversationPermissions = useMemo(
    () =>
      Object.values(toolPermissions).filter(
        (p) =>
          p.conversationId === conversationId &&
          p.status === "pending" &&
          !p.toolCallId,
      ),
    [toolPermissions, conversationId],
  );
  const [sending, setSending] = useState(false);
  // The bar that owns the composer's bottom padding publishes its height, and
  // the tip stack lifts above it. Measuring the composer alone missed that
  // padding, so a tip still covered the composer's lower edge.
  const [composerBar, setComposerBar] = useState<HTMLDivElement | null>(null);
  const composerBarElements = useMemo(() => [composerBar], [composerBar]);
  usePublishedCssLength(
    TIP_STACK_LIFT_VAR,
    composerBarElements,
    TIP_STACK_INSET_GAP,
  );
  const {
    stuck,
    scrollViewportRef,
    contentRef,
    handleScroll,
    scrollToBottom,
    pinToBottom,
  } = useStickToBottom({ conversationId, messageCount: messageIds.length });

  const handlePrompt = async (text: string) => {
    if (sending) return;
    pinToBottom();
    setSending(true);
    try {
      await sendChatMessage(conversationId, text);
    } catch (error) {
      getLogger().error("Failed to send message");
      showErrorSnackbar(error);
    } finally {
      setSending(false);
    }
  };

  const handleSent = () => {
    pinToBottom();
  };

  return (
    <Stack
      sx={{
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        height: "100%",
        overflow: "hidden",
      }}
    >
      <AgentLiveAnnouncer
        agentRunning={agentRunning}
        latestMessageId={messageIds.at(-1) ?? null}
        latestMessageRole={latestMessage?.role ?? null}
      />
      <FadingScrollArea
        fadeHeight={32}
        viewportRef={scrollViewportRef}
        onScroll={handleScroll}
        sx={{ pt: compact ? 1 : 5, pb: compact ? 1 : 5, px: 2 }}
      >
        <Stack
          ref={contentRef}
          sx={{ minHeight: "100%", justifyContent: "flex-end" }}
        >
          {messageIds.length === 0 ? (
            <ConversationZeroMessagesView
              conversationId={conversationId}
              messageLoadStatus={messageLoadStatus}
              intl={intl}
              onPrompt={handlePrompt}
            />
          ) : (
            <Stack spacing={1.5} sx={{ minWidth: 0 }}>
              {messageIds.map((id) => (
                <ChatMessageBubble key={id} id={id} />
              ))}
              {conversationPermissions.map((p) => (
                <ToolPermissionCard key={p.id} permission={p} />
              ))}
            </Stack>
          )}
        </Stack>
      </FadingScrollArea>

      {!stuck && messageIds.length > 0 && (
        <Box sx={{ display: "flex", justifyContent: "center", mt: -4 }}>
          <Button
            size="small"
            variant="contained"
            startIcon={<ArrowDownwardRounded />}
            onClick={() => {
              pinToBottom();
              scrollToBottom();
            }}
            sx={{ zIndex: 1 }}
          >
            <FormattedMessage defaultMessage="Back to latest" />
          </Button>
        </Box>
      )}

      <Box ref={setComposerBar} sx={{ px: 2, pb: 2 }}>
        <ChatPromptBox
          key={conversationId}
          conversationId={conversationId}
          running={agentRunning}
          onSend={handleSent}
        />
      </Box>
    </Stack>
  );
};

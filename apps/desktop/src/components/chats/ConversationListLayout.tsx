import { Plus, Search } from "lucide-react";
import {
  Box,
  Button,
  InputAdornment,
  InputBase,
  List,
  Stack,
  Typography,
} from "@mui/material";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import { loadConversations } from "../../actions/chat.actions";
import type { ChatState } from "../../state/chat.state";
import { useAppStore } from "../../store";
import {
  formatThreadDayGroupLabel,
  threadDayGroup,
  type ThreadDayGroup,
} from "../../utils/date.utils";
import { FadingScrollArea } from "../common/FadingScrollArea";
import { useClearSearchFocus } from "../common/use-clear-search-focus";
import { MetalChrome } from "../common/MetalChrome";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { ConversationListItem } from "./ConversationListItem";

type ConversationListLayoutProps = {
  selectedId: string | null;
  fullWidth?: boolean;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onDelete: (id: string) => void;
};

const GROUP_ORDER: ThreadDayGroup[] = ["today", "yesterday", "earlier"];
const SKELETON_TITLE_WIDTHS = ["74%", "62%", "80%"] as const;

const EmptyListMessage = ({
  title,
  description,
  action,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) => (
  <Box
    sx={{
      flexGrow: 1,
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: 0.75,
      px: 1.5,
      textAlign: "center",
    }}
  >
    <Typography variant="body2" sx={{ fontWeight: 600 }}>
      {title}
    </Typography>
    {description ? (
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        {description}
      </Typography>
    ) : null}
    {action}
  </Box>
);

const ConversationListSkeleton = ({ label }: { label: string }) => {
  const barSx = useSkeletonBarSx();
  return (
    <Stack
      role="status"
      aria-busy="true"
      aria-label={label}
      data-testid="conversation-list-skeleton"
      spacing={0.5}
      sx={{ px: 0.5, py: 0.5 }}
    >
      {SKELETON_TITLE_WIDTHS.map((titleWidth) => (
        <Stack
          key={titleWidth}
          spacing={0.75}
          sx={{ px: 1.25, py: 1, borderRadius: 1.5 }}
        >
          <Box sx={{ ...barSx, width: titleWidth, height: 13 }} />
          <Box sx={{ ...barSx, width: 52, height: 10 }} />
        </Stack>
      ))}
    </Stack>
  );
};

const renderEmptyConversationList = (
  status: ChatState["status"],
  loadingLabel: string,
): ReactNode => {
  if (status === "idle" || status === "loading") {
    return <ConversationListSkeleton label={loadingLabel} />;
  }
  if (status === "error") {
    return (
      <Stack
        role="status"
        spacing={1}
        sx={{
          flexGrow: 1,
          alignItems: "center",
          justifyContent: "center",
          px: 1.5,
        }}
      >
        <Typography
          variant="body2"
          sx={{ color: "text.secondary", textAlign: "center" }}
        >
          <FormattedMessage defaultMessage="Couldn't load your conversations." />
        </Typography>
        <Button
          size="small"
          variant="outlined"
          onClick={() => void loadConversations()}
          sx={{ textTransform: "none", borderRadius: 999 }}
        >
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      </Stack>
    );
  }
  return (
    <EmptyListMessage
      title={<FormattedMessage defaultMessage="No conversations yet" />}
      description={
        <FormattedMessage defaultMessage="Start one with New Thread above." />
      }
    />
  );
};

const useConversationListGroups = (
  conversationIds: string[],
  conversationById: ReturnType<typeof useAppStore.getState>["conversationById"],
  query: string,
  intl: ReturnType<typeof useIntl>,
) => {
  const conversations = useMemo(
    () =>
      conversationIds
        .map((id) => conversationById[id])
        .filter((conversation) => conversation != null),
    [conversationIds, conversationById],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return conversations;
    return conversations.filter((conversation) => {
      const title = conversation.title.trim()
        ? conversation.title
        : intl.formatMessage({ defaultMessage: "New conversation" });
      return title.toLowerCase().includes(needle);
    });
  }, [conversations, query, intl]);

  const grouped = useMemo(() => {
    const buckets: Record<ThreadDayGroup, typeof filtered> = {
      today: [],
      yesterday: [],
      earlier: [],
    };
    for (const conversation of filtered) {
      buckets[threadDayGroup(conversation.updatedAt)].push(conversation);
    }
    const occupied = GROUP_ORDER.filter((group) => buckets[group].length > 0);
    return { buckets, showLabels: occupied.length > 1, occupied };
  }, [filtered]);

  return { conversations, filtered, grouped };
};

const ConversationListBody = ({
  status,
  hasConversations,
  hasFilteredConversations,
  grouped,
  selectedId,
  intl,
  onSelect,
  onDelete,
  onClearSearch,
}: {
  status: ChatState["status"];
  hasConversations: boolean;
  hasFilteredConversations: boolean;
  grouped: ReturnType<typeof useConversationListGroups>["grouped"];
  selectedId: string | null;
  intl: IntlShape;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onClearSearch: () => void;
}) => {
  if (!hasConversations) {
    return renderEmptyConversationList(
      status,
      intl.formatMessage({ defaultMessage: "Loading conversations" }),
    );
  }
  if (!hasFilteredConversations) {
    return (
      <EmptyListMessage
        title={<FormattedMessage defaultMessage="No threads found" />}
        description={
          <FormattedMessage defaultMessage="Nothing matches that search." />
        }
        action={
          <Button size="small" variant="text" onClick={onClearSearch}>
            <FormattedMessage defaultMessage="Clear search" />
          </Button>
        }
      />
    );
  }
  return (
    <FadingScrollArea fadeHeight={16} sx={{ px: 0, py: 0.5 }}>
      {grouped.occupied.map((group) => (
        <Box key={group} sx={{ mb: 0.5 }}>
          {grouped.showLabels ? (
            <Typography
              variant="caption"
              sx={{
                display: "block",
                px: 1.25,
                pt: 0.75,
                pb: 0.25,
                color: "text.secondary",
                fontWeight: 600,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
              }}
            >
              {formatThreadDayGroupLabel(intl, group)}
            </Typography>
          ) : null}
          <List disablePadding>
            {grouped.buckets[group].map((conversation) => (
              <ConversationListItem
                key={conversation.id}
                conversation={conversation}
                selected={conversation.id === selectedId}
                onSelect={() => onSelect(conversation.id)}
                onDelete={() => onDelete(conversation.id)}
              />
            ))}
          </List>
        </Box>
      ))}
    </FadingScrollArea>
  );
};

export const ConversationListLayout = ({
  selectedId,
  fullWidth = false,
  onSelect,
  onNewChat,
  onDelete,
}: ConversationListLayoutProps) => {
  const intl = useIntl();
  const conversationIds = useAppStore((s) => s.chat.conversationIds);
  const status = useAppStore((s) => s.chat.status);
  const conversationById = useAppStore((s) => s.conversationById);
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement | null>(null);
  const clearSearch = useClearSearchFocus(setQuery, searchInput);

  const { conversations, filtered, grouped } = useConversationListGroups(
    conversationIds,
    conversationById,
    query,
    intl,
  );

  return (
    <Box
      sx={{
        width: fullWidth ? "100%" : 240,
        maxWidth: fullWidth ? "none" : 240,
        minWidth: fullWidth ? 0 : 240,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        gap: 1,
        pt: 1.5,
        px: 1,
      }}
    >
      <MetalChrome>
        <Button
          onClick={onNewChat}
          data-conversation-new
          data-active={selectedId == null ? "true" : undefined}
          startIcon={<Plus size={16} strokeWidth={2} />}
          sx={{
            justifyContent: "flex-start",
            textTransform: "none",
            fontWeight: 600,
            borderRadius: 1.5,
            px: 1.25,
            py: 0.75,
            color: "text.primary",
            bgcolor: selectedId == null ? "action.selected" : "transparent",
            border: 1,
            borderColor: "divider",
            "&:hover": {
              bgcolor: "action.hover",
            },
          }}
        >
          <FormattedMessage defaultMessage="New Thread" />
        </Button>
      </MetalChrome>

      {conversations.length > 0 ? (
        <InputBase
          inputRef={searchInput}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={intl.formatMessage({ defaultMessage: "Search chats" })}
          inputProps={{
            "aria-label": intl.formatMessage({
              defaultMessage: "Search chats",
            }),
          }}
          startAdornment={
            <InputAdornment position="start" sx={{ mr: 0.75 }}>
              <Search size={14} strokeWidth={2} />
            </InputAdornment>
          }
          sx={{
            mx: 0.25,
            px: 1,
            py: 0.5,
            borderRadius: 1.5,
            bgcolor: "action.hover",
            fontSize: "0.8125rem",
          }}
        />
      ) : null}

      <ConversationListBody
        status={status}
        hasConversations={conversations.length > 0}
        hasFilteredConversations={filtered.length > 0}
        grouped={grouped}
        selectedId={selectedId}
        intl={intl}
        onSelect={onSelect}
        onDelete={onDelete}
        onClearSearch={clearSearch}
      />
    </Box>
  );
};

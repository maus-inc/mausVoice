import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { Box, Chip, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { showErrorSnackbar } from "../../actions/app.actions";
import type { AppState } from "../../state/app.state";
import type { TranscriptionsState } from "../../state/transcriptions.state";
import { useAppStore } from "../../store";
import { refreshVisibleTranscriptions } from "../../utils/visible-transcriptions";
import { EmptyState } from "../common/EmptyState";
import { EmptyStateArt } from "../common/empty-state-art";
import { ListLoadErrorState } from "../common/ListLoadErrorState";
import {
  buildHistoryItems,
  type HistoryListItem,
} from "../transcriptions/history-items";
import { HistoryListSkeleton } from "../transcriptions/HistoryListSkeleton";
import {
  PendingHistoryAnnouncer,
  PendingHistoryRow,
  usePendingHistoryEntries,
} from "../transcriptions/PendingHistoryRow";
import { TranscriptionRow } from "../transcriptions/TranscriptRow";

/** The section shows the newest two entries, pending ones included. */
const RECENT_LIMIT = 2;

const getRecentItems = (state: AppState): HistoryListItem[] =>
  buildHistoryItems(
    state.transcriptions.pendingHistoryEntries,
    state.transcriptions.transcriptionIds,
    state.transcriptionById,
  ).slice(0, RECENT_LIMIT);

const retryRecentTranscriptions = async (isCurrent: () => boolean) => {
  try {
    await refreshVisibleTranscriptions(isCurrent);
  } catch (error) {
    showErrorSnackbar(error);
  }
};

const renderZeroRecentState = (
  status: TranscriptionsState["status"],
  onRetry: () => void,
  onViewHistory: () => void,
): ReactNode => {
  if (status === "idle" || status === "loading") {
    return <HistoryListSkeleton rows={2} />;
  }
  if (status === "error") {
    return (
      <ListLoadErrorState
        density="compact"
        title={
          <FormattedMessage defaultMessage="Couldn't load your history." />
        }
        onRetry={onRetry}
      />
    );
  }
  return (
    <EmptyState
      density="compact"
      art={<EmptyStateArt variant="history" />}
      title={<FormattedMessage defaultMessage="No transcriptions yet." />}
      description={
        <FormattedMessage defaultMessage="Dictate something, and it will appear here." />
      }
      action={{
        label: <FormattedMessage defaultMessage="Open history" />,
        onClick: onViewHistory,
        variant: "outlined",
      }}
    />
  );
};

export const HomeRecentTranscriptions = () => {
  const navigate = useNavigate();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const recentIds = useAppStore(
    (state) => state.transcriptions.transcriptionIds,
  );
  const status = useAppStore((state) => state.transcriptions.status);
  const pendingEntries = usePendingHistoryEntries();
  const recentItems = useAppStore(getRecentItems);
  const handleViewAll = useCallback(() => {
    navigate("/dashboard/transcriptions");
  }, [navigate]);
  const handleRetry = useCallback(() => {
    void retryRecentTranscriptions(() => mountedRef.current);
  }, []);

  return (
    <Box
      component="section"
      aria-labelledby="home-recent-transcriptions-heading"
    >
      <Typography
        id="home-recent-transcriptions-heading"
        variant="h6"
        sx={{ fontWeight: 600, mb: 1 }}
      >
        <FormattedMessage defaultMessage="Recent transcriptions" />
      </Typography>
      <PendingHistoryAnnouncer active={pendingEntries.length > 0} />
      {recentItems.map((item) =>
        item.pending ? (
          <PendingHistoryRow key={item.id} />
        ) : (
          <TranscriptionRow key={item.id} id={item.id} />
        ),
      )}
      {recentIds.length > 0 ? (
        <Box sx={{ display: "flex", justifyContent: "center", mt: 0.5 }}>
          <Chip
            label={<FormattedMessage defaultMessage="View all" />}
            variant="outlined"
            clickable
            onClick={handleViewAll}
            sx={{ border: "none" }}
          />
        </Box>
      ) : null}
      {recentItems.length === 0
        ? renderZeroRecentState(status, handleRetry, handleViewAll)
        : null}
    </Box>
  );
};

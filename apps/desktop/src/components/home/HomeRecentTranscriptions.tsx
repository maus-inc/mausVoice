import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Box, Chip, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { showErrorSnackbar } from "../../actions/app.actions";
import type { TranscriptionsState } from "../../state/transcriptions.state";
import { useAppStore } from "../../store";
import { refreshVisibleTranscriptions } from "../../utils/visible-transcriptions";
import { EmptyState } from "../common/EmptyState";
import { EmptyStateArt } from "../common/empty-state-art";
import { ListLoadErrorState } from "../common/ListLoadErrorState";
import { HistoryListSkeleton } from "../transcriptions/HistoryListSkeleton";
import { TranscriptionRow } from "../transcriptions/TranscriptRow";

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
  const topIds = useMemo(() => recentIds.slice(0, 2), [recentIds]);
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
        component="h2"
        variant="h6"
        sx={{ fontWeight: 600, mb: 1 }}
      >
        <FormattedMessage defaultMessage="Recent transcriptions" />
      </Typography>
      {topIds.length > 0 ? (
        <>
          {topIds.map((id) => (
            <TranscriptionRow key={id} id={id} />
          ))}
          <Box sx={{ display: "flex", justifyContent: "center", mt: 0.5 }}>
            <Chip
              label={<FormattedMessage defaultMessage="View all" />}
              variant="outlined"
              clickable
              onClick={handleViewAll}
              sx={{ border: "none" }}
            />
          </Box>
        </>
      ) : (
        renderZeroRecentState(status, handleRetry, handleViewAll)
      )}
    </Box>
  );
};

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Box, Button, Chip, Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { showErrorSnackbar } from "../../actions/app.actions";
import type { TranscriptionsState } from "../../state/transcriptions.state";
import { useAppStore } from "../../store";
import { refreshVisibleTranscriptions } from "../../utils/visible-transcriptions";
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
      <Stack spacing={1} sx={{ alignItems: "flex-start", mt: 1 }}>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="Couldn't load your history." />
        </Typography>
        <Button
          size="small"
          variant="outlined"
          onClick={onRetry}
          sx={{ textTransform: "none", borderRadius: 999 }}
        >
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      </Stack>
    );
  }
  return (
    <Stack spacing={1} sx={{ alignItems: "flex-start", mt: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        <FormattedMessage defaultMessage="No transcriptions yet." />
      </Typography>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        <FormattedMessage defaultMessage="Dictate something, and it will appear here." />
      </Typography>
      <Chip
        label={<FormattedMessage defaultMessage="Open history" />}
        variant="outlined"
        clickable
        onClick={onViewHistory}
        sx={{ border: "none" }}
      />
    </Stack>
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

import { Box, Stack } from "@mui/material";
import { useCallback } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { loadAppTargets } from "../../actions/app-target.actions";
import { loadTones, setActiveTone } from "../../actions/tone.actions";
import { useAsyncEffect } from "../../hooks/async.hooks";
import type { TonesLoadStatus } from "../../state/tones.state";
import { useAppStore } from "../../store";
import { isPostProcessingOff } from "../../utils/post-processing.utils";
import { ListLoadErrorState } from "../common/ListLoadErrorState";
import { StateMessage } from "../common/StateMessage";
import { ScrollListPage } from "../common/ScrollListPage";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { ToneSelect } from "../tones/ToneSelect";
import { AppStylingRow } from "./AppStylingRow";
import { LocalStylingNotice } from "./LocalStylingNotice";

const APP_TARGET_SKELETON_WIDTHS = ["28%", "34%", "24%"] as const;

const AppStylingListSkeleton = ({ label }: { label: string }) => {
  const barSx = useSkeletonBarSx();
  return (
    <Box
      role="status"
      aria-busy="true"
      aria-label={label}
      data-testid="app-styling-list-skeleton"
    >
      {APP_TARGET_SKELETON_WIDTHS.map((nameWidth) => (
        <Stack
          key={nameWidth}
          direction="row"
          spacing={1.5}
          sx={{
            alignItems: "center",
            justifyContent: "space-between",
            py: 1.25,
          }}
        >
          <Stack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center", flex: 1 }}
          >
            <Box
              sx={{
                ...barSx,
                width: 32,
                height: 32,
                borderRadius: 1.5,
                flexShrink: 0,
              }}
            />
            <Box sx={{ ...barSx, width: nameWidth, height: 16 }} />
          </Stack>
          <Box
            sx={{
              ...barSx,
              width: 140,
              height: 32,
              borderRadius: 1.5,
              flexShrink: 0,
            }}
          />
        </Stack>
      ))}
    </Box>
  );
};

const isPendingStatus = (status: TonesLoadStatus): boolean =>
  status === "idle" || status === "loading";

const isInitialAppStylingLoading = (
  count: number,
  tonesStatus: TonesLoadStatus,
  appTargetsStatus: TonesLoadStatus,
): boolean =>
  count === 0 &&
  tonesStatus !== "error" &&
  appTargetsStatus !== "error" &&
  (isPendingStatus(tonesStatus) || isPendingStatus(appTargetsStatus));

const isInitialAppStylingError = (
  count: number,
  tonesStatus: TonesLoadStatus,
  appTargetsStatus: TonesLoadStatus,
): boolean =>
  tonesStatus === "error" || (count === 0 && appTargetsStatus === "error");

const retryAppStylingLoad = async () => {
  try {
    await Promise.all([loadTones(), loadAppTargets()]);
  } catch (error) {
    showErrorSnackbar(error);
  }
};

export function AppStylingLayout() {
  const intl = useIntl();

  useAsyncEffect(async () => {
    await retryAppStylingLoad();
  }, []);

  const sortedAppTargetIds = useAppStore((state) =>
    Object.values(state.appTargetById)
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((target) => target.id),
  );
  const tonesStatus = useAppStore((state) => state.tones.status);
  const appTargetsStatus = useAppStore((state) => state.tones.appTargetsStatus);
  const isInitialLoading = isInitialAppStylingLoading(
    sortedAppTargetIds.length,
    tonesStatus,
    appTargetsStatus,
  );
  const isInitialError = isInitialAppStylingError(
    sortedAppTargetIds.length,
    tonesStatus,
    appTargetsStatus,
  );

  const activeToneId = useAppStore((state) => {
    return state.userPrefs?.activeToneId ?? null;
  });

  const handleActiveToneChange = useCallback((toneId: string | null) => {
    void setActiveTone(toneId);
  }, []);

  const postProcessingOff = useAppStore(isPostProcessingOff);

  return (
    <ScrollListPage
      wrapHeaderAction
      title={<FormattedMessage defaultMessage="Writing Styles" />}
      subtitle={
        <Stack spacing={1.5}>
          <Box>
            {postProcessingOff ? (
              <LocalStylingNotice />
            ) : (
              <FormattedMessage defaultMessage="Choose how you want to sound based on what app you're using." />
            )}
          </Box>
          {sortedAppTargetIds.length > 0 && tonesStatus === "error" && (
            <ListLoadErrorState
              title={
                <FormattedMessage defaultMessage="Couldn't load your styles." />
              }
              onRetry={() => void retryAppStylingLoad()}
            />
          )}
        </Stack>
      }
      action={
        <ToneSelect
          value={activeToneId}
          trueDefault={true}
          onToneChange={handleActiveToneChange}
          formControlSx={{
            minWidth: 200,
            "@media (max-width: 900px)": { minWidth: 160 },
          }}
          label={intl.formatMessage({ defaultMessage: "Default style" })}
          postProcessingOff={postProcessingOff}
        />
      }
      items={sortedAppTargetIds}
      loading={isInitialLoading}
      loadingState={
        <AppStylingListSkeleton
          label={intl.formatMessage({ defaultMessage: "Loading app styles" })}
        />
      }
      computeItemKey={(id) => id}
      renderItem={(id) => <AppStylingRow key={id} id={id} />}
      emptyState={
        isInitialError ? (
          <ListLoadErrorState
            title={
              <FormattedMessage defaultMessage="Couldn't load your app styles." />
            }
            onRetry={() => void retryAppStylingLoad()}
          />
        ) : (
          <StateMessage
            title={<FormattedMessage defaultMessage="How it works" />}
            description={
              // Numbered steps read as a list, so they start at the same left
              // edge while the heading above them stays centred.
              <Stack spacing={1} sx={{ textAlign: "start" }}>
                <span>
                  <FormattedMessage defaultMessage="1. Open up the app you want to style (like Slack or Chrome)." />
                </span>
                <span>
                  <FormattedMessage defaultMessage='2. Click on the mausVoice icon in the menu bar, and click "Register current app".' />
                </span>
                <span>
                  <FormattedMessage defaultMessage="3. Go back to mausVoice, and select a writing style for that app." />
                </span>
              </Stack>
            }
          />
        )
      }
    />
  );
}

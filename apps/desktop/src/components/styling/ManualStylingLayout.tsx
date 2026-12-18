import { Box, Link, Stack, Typography } from "@mui/material";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { loadTones } from "../../actions/tone.actions";
import { useAsyncEffect } from "../../hooks/async.hooks";
import type { TonesLoadStatus } from "../../state/tones.state";
import { produceAppState, useAppStore } from "../../store";
import {
  getHotkeyCombosForAction,
  SWITCH_WRITING_STYLE_BACKWARD_HOTKEY,
  SWITCH_WRITING_STYLE_FORWARD_HOTKEY,
} from "../../utils/keyboard.utils";
import { isPostProcessingOff } from "../../utils/post-processing.utils";
import { getActiveManualToneIds } from "../../utils/tone.utils";
import { HotkeyBadge } from "../common/HotkeyBadge";
import { ListLoadErrorState } from "../common/ListLoadErrorState";
import { ScrollListPage } from "../common/ScrollListPage";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { LocalStylingNotice } from "./LocalStylingNotice";
import { ManualAddStyle } from "./ManualAddStyle";
import { ManualStylingRow } from "./ManualStylingRow";

const STYLE_SKELETON_ROWS = [
  ["26%", "64%"],
  ["32%", "56%"],
  ["22%", "70%"],
] as const;

const ManualStylingListSkeleton = ({ label }: { label: string }) => {
  const barSx = useSkeletonBarSx();
  return (
    <Box
      role="status"
      aria-busy="true"
      aria-label={label}
      data-testid="manual-styling-list-skeleton"
    >
      {STYLE_SKELETON_ROWS.map(([titleWidth, promptWidth]) => (
        <Stack
          key={`${titleWidth}-${promptWidth}`}
          direction="row"
          spacing={1.5}
          sx={{ alignItems: "center", py: 1.5 }}
        >
          <Box
            sx={{
              ...barSx,
              width: 18,
              height: 18,
              borderRadius: "50%",
              flexShrink: 0,
            }}
          />
          <Stack spacing={0.75} sx={{ flex: 1 }}>
            <Box sx={{ ...barSx, width: titleWidth, height: 16 }} />
            <Box sx={{ ...barSx, width: promptWidth, height: 14 }} />
          </Stack>
        </Stack>
      ))}
    </Box>
  );
};

const isInitialTonesLoading = (
  count: number,
  status: TonesLoadStatus,
): boolean => count === 0 && (status === "idle" || status === "loading");

const retryTonesLoad = async () => {
  try {
    await loadTones();
  } catch (error) {
    showErrorSnackbar(error);
  }
};

function StylingSubtitle() {
  const forwardCombos = useAppStore((state) =>
    getHotkeyCombosForAction(state, SWITCH_WRITING_STYLE_FORWARD_HOTKEY),
  );
  const backwardCombos = useAppStore((state) =>
    getHotkeyCombosForAction(state, SWITCH_WRITING_STYLE_BACKWARD_HOTKEY),
  );

  const openShortcuts = () =>
    produceAppState((draft) => {
      draft.settings.shortcutsDialogOpen = true;
    });

  if (forwardCombos.length === 0 && backwardCombos.length === 0) {
    return (
      <FormattedMessage
        defaultMessage="Choose different writing styles to change how you sound. You can also <link>set up hotkeys</link> to cycle between them while dictating."
        values={{
          link: (chunks: React.ReactNode) => (
            <Link
              key="setup-hotkeys"
              component="button"
              sx={{ verticalAlign: "baseline", fontSize: "inherit" }}
              onClick={openShortcuts}
            >
              {chunks}
            </Link>
          ),
        }}
      />
    );
  }

  const backwardHotkey = backwardCombos[0] ? (
    <HotkeyBadge
      key="backward"
      keys={backwardCombos[0]}
      onClick={openShortcuts}
      sx={{ mx: 0.25, verticalAlign: "middle", transform: "scale(0.8)" }}
    />
  ) : null;
  const forwardHotkey = forwardCombos[0] ? (
    <HotkeyBadge
      key="forward"
      keys={forwardCombos[0]}
      onClick={openShortcuts}
      sx={{ mx: 0.25, verticalAlign: "middle", transform: "scale(0.8)" }}
    />
  ) : null;

  if (backwardHotkey && forwardHotkey) {
    return (
      <FormattedMessage
        defaultMessage="Use {backwardHotkey} or {forwardHotkey} while dictating to switch writing styles and change how you sound."
        values={{ backwardHotkey, forwardHotkey }}
      />
    );
  }

  const hotkey = forwardHotkey ?? backwardHotkey;
  return (
    <FormattedMessage
      defaultMessage="Choose different writing styles to change how you sound. While dictating, press {hotkey} to cycle between them."
      values={{ hotkey }}
    />
  );
}

export function ManualStylingLayout() {
  const intl = useIntl();
  useAsyncEffect(async () => {
    await retryTonesLoad();
  }, []);

  const toneIds = useAppStore((state) =>
    getActiveManualToneIds(state).filter((id) => Boolean(state.toneById[id])),
  );
  const tonesStatus = useAppStore((state) => state.tones.status);
  const isInitialLoading = isInitialTonesLoading(toneIds.length, tonesStatus);
  const isInitialError = toneIds.length === 0 && tonesStatus === "error";
  const postProcessingOff = useAppStore(isPostProcessingOff);

  return (
    <ScrollListPage
      title={<FormattedMessage defaultMessage="Writing Styles" />}
      subtitle={
        postProcessingOff ? (
          // The list below mixes built-in styles with custom prompts, and only
          // the first kind can run without a provider. The note says which is
          // which before a style is picked, not after a dictation comes back
          // unstyled.
          //
          // A block, not a stack: the subtitle interpolates hotkey badges into
          // its sentence, and a flex container would stack each part of that
          // sentence on its own line.
          <Box>
            <StylingSubtitle />
            <Box sx={{ mt: 1.5 }}>
              <LocalStylingNotice />
            </Box>
          </Box>
        ) : (
          <StylingSubtitle />
        )
      }
      action={<ManualAddStyle />}
      items={toneIds}
      loading={isInitialLoading}
      loadingState={
        <ManualStylingListSkeleton
          label={intl.formatMessage({ defaultMessage: "Loading styles" })}
        />
      }
      computeItemKey={(id) => id}
      renderItem={(id) => <ManualStylingRow key={id} id={id} />}
      emptyState={
        isInitialError ? (
          <ListLoadErrorState
            title={
              <FormattedMessage defaultMessage="Couldn't load your styles." />
            }
            onRetry={() => void retryTonesLoad()}
          />
        ) : (
          <Stack
            spacing={1}
            sx={{
              alignItems: "flex-start",
              width: 300,
              alignSelf: "center",
              mx: "auto",
            }}
          >
            <Typography variant="h6" component="h2">
              <FormattedMessage defaultMessage="No styles yet" />
            </Typography>
            <Typography variant="body2">
              <FormattedMessage defaultMessage="Create a style to customize how your voice transcriptions are formatted and refined." />
            </Typography>
          </Stack>
        )
      }
    />
  );
}

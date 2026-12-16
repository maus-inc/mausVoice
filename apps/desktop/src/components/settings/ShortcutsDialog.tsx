import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
  Typography,
} from "@mui/material";
import { Fragment, useId } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { produceAppState, useAppStore } from "../../store";
import { getIsAssistantModeEnabled } from "../../utils/assistant-mode.utils";
import { getEffectiveStylingMode } from "../../utils/feature.utils";
import { logOnRejection } from "../../utils/promise.utils";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { HotkeySetting } from "./HotkeySetting";
import {
  DIALOG_SHORTCUTS,
  SHORTCUT_COPY,
  shortcutDescription,
} from "./shortcut-copy";

const SHORTCUT_SKELETON_ROWS = [
  ["34%", "78%"],
  ["38%", "72%"],
  ["42%", "82%"],
  ["36%", "74%"],
  ["32%", "68%"],
] as const;

const ShortcutsDialogSkeleton = ({ label }: { label: string }) => {
  const barSx = useSkeletonBarSx();
  return (
    <Stack
      spacing={3}
      role="status"
      aria-busy="true"
      aria-label={label}
      data-testid="shortcuts-dialog-skeleton"
    >
      {SHORTCUT_SKELETON_ROWS.map(([titleWidth, descriptionWidth]) => (
        <Stack
          key={`${titleWidth}-${descriptionWidth}`}
          direction="row"
          spacing={2}
          sx={{ alignItems: "flex-start", justifyContent: "space-between" }}
        >
          <Stack spacing={0.75} sx={{ flex: 1 }}>
            <Box sx={{ ...barSx, width: titleWidth, height: 16 }} />
            <Box sx={{ ...barSx, width: descriptionWidth, height: 14 }} />
          </Stack>
          <Box
            sx={{
              ...barSx,
              width: 112,
              height: 36,
              borderRadius: 1.5,
              flexShrink: 0,
            }}
          />
        </Stack>
      ))}
    </Stack>
  );
};

export const ShortcutsDialog = () => {
  const intl = useIntl();
  const titleId = useId();
  const descriptionId = useId();
  const assistantModeEnabled = useAppStore(getIsAssistantModeEnabled);
  const { open, hotkeysStatus, isManualStyling } = useAppStore((state) => ({
    open: state.settings.shortcutsDialogOpen,
    hotkeysStatus: state.settings.hotkeysStatus,
    isManualStyling: getEffectiveStylingMode(state) === "manual",
  }));

  const handleClose = () => {
    produceAppState((draft) => {
      draft.settings.shortcutsDialogOpen = false;
    });
  };

  const renderContent = () => {
    if (hotkeysStatus === "idle" || hotkeysStatus === "loading") {
      return (
        <ShortcutsDialogSkeleton
          label={intl.formatMessage({ defaultMessage: "Loading shortcuts" })}
        />
      );
    }

    if (hotkeysStatus === "error") {
      return (
        <Stack
          direction="row"
          spacing={2}
          sx={{
            py: 2,
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Typography variant="body2" color="text.secondary" role="status">
            <FormattedMessage defaultMessage="Could not load shortcuts" />
          </Typography>
          <Button
            size="small"
            onClick={() =>
              logOnRejection(loadHotkeys(), "shortcuts dialog: loadHotkeys")
            }
          >
            <FormattedMessage defaultMessage="Try again" />
          </Button>
        </Stack>
      );
    }

    // Every key stays listed. An assistant key pressed while the feature is
    // off opens the setting that turns it on, so hiding the row would hide the
    // one place that says so, and someone who already bound the key would have
    // no way back to it.
    const styleRows = isManualStyling
      ? [SHORTCUT_COPY.nextStyle, SHORTCUT_COPY.previousStyle]
      : [];
    return (
      <Stack spacing={0}>
        {DIALOG_SHORTCUTS.map((row, index) => (
          <Fragment key={row.action}>
            {index > 0 && <Divider />}
            <Box sx={{ py: 2 }}>
              <HotkeySetting
                title={row.title}
                description={shortcutDescription(row, { assistantModeEnabled })}
                actionName={row.action}
              />
            </Box>
          </Fragment>
        ))}
        {styleRows.length > 0 && (
          <>
            <Divider />
            <Typography
              // A heading, not just styled text: the conditional group is a
              // section of the dialog, and a screen reader navigating by
              // heading has to be able to reach it the way the eye does.
              component="h3"
              variant="caption"
              sx={{
                color: "text.secondary",
                fontWeight: 600,
                pt: 2,
                pb: 0.5,
              }}
            >
              <FormattedMessage defaultMessage="Style switching" />
            </Typography>
            {styleRows.map((row, index) => (
              <Fragment key={row.action}>
                {index > 0 && <Divider />}
                <Box sx={{ py: 2 }}>
                  <HotkeySetting
                    title={row.title}
                    description={row.description}
                    actionName={row.action}
                  />
                </Box>
              </Fragment>
            ))}
          </>
        )}
      </Stack>
    );
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <DialogTitle id={`${titleId}-wrapper`}>
        <Stack spacing={1}>
          {/* The DialogTitle element is already the dialog's h2. Styling this
              line as h6 without rendering a second heading keeps one title in
              the outline, so the group heading below it is subordinate to the
              title rather than to a nested h6, the way DeleteAccountDialog
              marks its own title. */}
          <Typography
            id={titleId}
            variant="h6"
            component="div"
            sx={{ fontWeight: 600 }}
          >
            <FormattedMessage defaultMessage="Keyboard shortcuts" />
          </Typography>
          <Typography id={descriptionId} variant="body2" color="textSecondary">
            <FormattedMessage defaultMessage="Customize your keyboard shortcuts. Keyboard shortcuts can be triggered from within any app." />
          </Typography>
        </Stack>
      </DialogTitle>
      <DialogContent dividers>{renderContent()}</DialogContent>
      <DialogActions>
        <Button onClick={handleClose}>
          <FormattedMessage defaultMessage="Close" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};

import { TriangleAlert } from "lucide-react";
import {
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import { ChangeEvent, useEffect, useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { getAppState, produceAppState, useAppStore } from "../../store";
import {
  getIsAssistantModeEnabled,
  getIsPowerModeEnabled,
} from "../../utils/assistant-mode.utils";
import { AGENT_DICTATE_HOTKEY } from "../../utils/keyboard.utils";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";
import { SettingSection } from "../common/SettingSection";
import { AIAgentModeConfiguration } from "./AIAgentModeConfiguration";
import { HotkeySetting } from "./HotkeySetting";

const ToggleRow = ({
  title,
  description,
  checked,
  onChange,
  ariaLabel,
}: {
  title: React.ReactNode;
  description: React.ReactNode;
  checked: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  ariaLabel?: string;
}) => {
  const accessibleLabel =
    ariaLabel || (typeof title === "string" ? title : undefined);
  return (
    <SettingSection
      title={title}
      description={description}
      action={
        <Switch
          checked={checked}
          onChange={onChange}
          slotProps={{
            input: {
              "aria-label": accessibleLabel,
            },
          }}
        />
      }
      sx={{
        alignItems: "flex-start",
        width: "100%",
      }}
    />
  );
};

export const AIAgentModeDialog = () => {
  const intl = useIntl();
  const open = useAppStore((state) => state.settings.agentModeDialogOpen);
  const titleId = useDialogTitleId();
  const warningTitleId = useId();
  const warningDescriptionId = useId();
  const warningTitleRef = useRef<HTMLHeadingElement>(null);
  const assistantModeEnabled = useAppStore(getIsAssistantModeEnabled);
  const powerModeEnabled = useAppStore(getIsPowerModeEnabled);
  const [powerModeWarningOpen, setPowerModeWarningOpen] = useState(false);
  const warningOpenRef = useRef(false);
  const closePowerWarning = () => {
    warningOpenRef.current = false;
    setPowerModeWarningOpen(false);
  };
  useEffect(() => {
    if (!open) {
      warningOpenRef.current = false;
      setPowerModeWarningOpen(false);
    }
  }, [open]);
  const handleClose = () => {
    closePowerWarning();
    produceAppState((draft) => {
      draft.settings.agentModeDialogOpen = false;
    });
  };

  const handleAssistantModeToggle = (event: ChangeEvent<HTMLInputElement>) => {
    produceAppState((draft) => {
      draft.local.assistantModeEnabled = event.target.checked;
    });
  };

  const handlePowerModeToggle = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.checked) {
      warningOpenRef.current = true;
      setPowerModeWarningOpen(true);
    } else {
      produceAppState((draft) => {
        draft.local.powerModeEnabled = false;
      });
    }
  };

  const handleConfirmPowerMode = () => {
    // The enclosing settings dialog can close from outside this component.
    // A stale confirmation event must not enable power mode after it closes.
    if (
      !warningOpenRef.current ||
      !getAppState().settings.agentModeDialogOpen
    ) {
      closePowerWarning();
      return;
    }
    closePowerWarning();
    produceAppState((draft) => {
      draft.local.powerModeEnabled = true;
    });
  };

  return (
    <>
      <Dialog
        open={open && powerModeWarningOpen}
        onClose={closePowerWarning}
        maxWidth="xs"
        fullWidth
        aria-labelledby={warningTitleId}
        slotProps={{
          transition: {
            onEntered: () => {
              if (
                warningOpenRef.current &&
                getAppState().settings.agentModeDialogOpen
              ) {
                warningTitleRef.current?.focus();
              }
            },
          },
          paper: {
            sx: {
              containerType: "inline-size",
              "@container (max-width: 220px)": {
                "& .MuiDialogContent-root": {
                  flex: "0 0 auto",
                  overflow: "visible",
                  px: 1.5,
                  overflowWrap: "anywhere",
                },
                "& .MuiDialogActions-root": {
                  flexDirection: "column",
                  alignItems: "stretch",
                  gap: 1,
                  px: 1.5,
                  "& > :not(style) ~ :not(style)": { ml: 0 },
                  "& .MuiButton-root": {
                    minWidth: 0,
                    whiteSpace: "normal",
                    overflowWrap: "anywhere",
                  },
                },
              },
              "@media (max-width: 480px) and (max-height: 500px)": {
                m: 1.5,
                width: "calc(100% - 24px)",
                maxHeight: "calc(100% - 24px)",
              },
              "@media (max-width: 480px) and (max-height: 240px)": {
                m: 0,
                width: "100%",
                maxWidth: "100%",
                maxHeight: "100%",
                borderRadius: 0,
                "& .MuiDialogTitle-root": {
                  px: 1.5,
                  py: 0.5,
                  fontSize: (theme) =>
                    theme.typography.titleSmall?.fontSize ?? 15,
                  lineHeight: (theme) =>
                    theme.typography.titleSmall?.lineHeight ?? 1.35,
                },
                // When both compact-width and short-height rules apply, keep the
                // warning copy scrollable so its acknowledgement actions stay visible.
                "& .MuiDialogContent-root.MuiDialogContent-root": {
                  flex: "1 1 auto",
                  minHeight: 0,
                  overflowX: "hidden",
                  overflowY: "auto",
                  px: 1,
                  py: 0.75,
                },
                "& .MuiDialogActions-root": {
                  px: 1,
                  py: 0.5,
                  gap: 0.5,
                },
                "& .MuiDialogActions-root .MuiButton-root": {
                  minWidth: 0,
                  minHeight: 32,
                  px: 0.75,
                  py: 0.25,
                  fontSize: (theme) =>
                    theme.typography.labelSmall?.fontSize ?? 12,
                  lineHeight: (theme) =>
                    theme.typography.labelSmall?.lineHeight ?? 1.3,
                  whiteSpace: "normal",
                  overflowWrap: "anywhere",
                },
              },
            },
          },
        }}
      >
        <DialogTitle
          ref={warningTitleRef}
          id={warningTitleId}
          tabIndex={-1}
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1,
            "&:focus-visible": {
              outline: `${FOCUS_OUTLINE_WIDTH} solid`,
              outlineColor: "primary.main",
              outlineOffset: -2,
              borderRadius: 1,
            },
          }}
        >
          <TriangleAlert
            size={20}
            strokeWidth={1.9}
            style={{ color: "var(--app-palette-warning-main)" }}
          />
          <FormattedMessage defaultMessage="Enable power mode?" />
        </DialogTitle>
        <DialogContent
          id={warningDescriptionId}
          role="region"
          aria-labelledby={warningTitleId}
          tabIndex={0}
          sx={{
            "&:focus-visible": {
              outline: `${FOCUS_OUTLINE_WIDTH} solid`,
              outlineColor: "primary.main",
              outlineOffset: -2,
            },
          }}
        >
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="Power mode allows the assistant to run terminal commands on your computer. This is powerful but inherently dangerous; commands run with your full user permissions and can modify files, install software, or access sensitive data." />
          </Typography>
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
              mt: 1.5,
            }}
          >
            <FormattedMessage defaultMessage="This feature is very experimental. Only enable this if you know what you're doing. You will still be asked to approve each command before it runs." />
          </Typography>
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
              mt: 1.5,
              fontWeight: 600,
            }}
          >
            <FormattedMessage defaultMessage="By enabling power mode, you accept full responsibility for any actions taken by the assistant. mausVoice is not liable for any consequences resulting from commands executed on your system." />
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={closePowerWarning}>
            <FormattedMessage defaultMessage="Cancel" />
          </Button>
          <Button
            onClick={handleConfirmPowerMode}
            color="warning"
            variant="contained"
          >
            <FormattedMessage defaultMessage="I understand, enable power mode" />
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={open}
        onClose={handleClose}
        maxWidth="sm"
        fullWidth
        aria-labelledby={titleId}
        slotProps={{
          paper: {
            sx: {
              containerType: "inline-size",
              "@container (max-width: 220px)": {
                "& .MuiDialogContent-root": { px: 1 },
                "& [data-api-key-id]": { p: 0.5 },
                "& .MuiStack-root": { minWidth: 0 },
                "& .MuiTabs-root": { minWidth: 0 },
                "& .MuiTabs-list": { width: "100%" },
                "& .MuiTab-root": { px: 0.5 },
              },
              "@media (max-width: 480px) and (max-height: 500px)": {
                m: 1.5,
                width: "calc(100% - 24px)",
                maxHeight: "calc(100% - 24px)",
              },
              "@media (max-width: 480px) and (max-height: 240px)": {
                m: 0,
                width: "100%",
                maxWidth: "100%",
                maxHeight: "100%",
                borderRadius: 0,
                "& .MuiDialogTitle-root": {
                  px: 1.5,
                  py: 0.5,
                  fontSize: (theme) =>
                    theme.typography.titleSmall?.fontSize ?? 15,
                  lineHeight: (theme) =>
                    theme.typography.titleSmall?.lineHeight ?? 1.35,
                },
                "& .MuiDialogContent-root": { px: 1, py: 0.75 },
                "& .MuiDialogActions-root": { px: 1, py: 0.5 },
                "& .MuiDialogActions-root .MuiButton-root": {
                  minHeight: 36,
                  py: 0.5,
                },
              },
            },
          },
        }}
      >
        <DialogTitleWithClose
          onClose={handleClose}
          titleId={titleId}
          sx={{
            "@media (max-width: 480px) and (max-height: 500px)": {
              px: 2,
              pt: 1,
              pb: 0.5,
              fontSize: (theme) => theme.typography.titleMedium?.fontSize ?? 17,
              lineHeight: (theme) =>
                theme.typography.titleMedium?.lineHeight ?? 1.35,
              flexWrap: "wrap",
              "& > span": {
                flexWrap: "wrap",
                overflowWrap: "anywhere",
              },
            },
            "@media (max-width: 480px) and (max-height: 240px)": {
              px: 1.5,
              pt: 0.5,
              pb: 0.5,
              fontSize: (theme) => theme.typography.titleSmall?.fontSize ?? 15,
              lineHeight: (theme) =>
                theme.typography.titleSmall?.lineHeight ?? 1.35,
              flexWrap: "nowrap",
            },
          }}
        >
          <FormattedMessage defaultMessage="Assistant mode" />
          <Chip label="Beta" size="small" color="primary" />
        </DialogTitleWithClose>
        <DialogContent dividers>
          <Stack
            spacing={3}
            sx={{
              alignItems: "flex-start",
            }}
          >
            <Typography
              variant="body1"
              sx={{
                color: "text.secondary",
              }}
            >
              <FormattedMessage defaultMessage="Assistant mode follows commands you dictate instead of just cleaning up text." />
            </Typography>

            <AIAgentModeConfiguration />
            <Divider flexItem />

            <HotkeySetting
              title={<FormattedMessage defaultMessage="Assistant hotkey" />}
              description={
                <FormattedMessage defaultMessage="Press this key combination to start assistant mode." />
              }
              actionName={AGENT_DICTATE_HOTKEY}
            />

            <Divider flexItem />

            <ToggleRow
              title={<FormattedMessage defaultMessage="Assistant mode" />}
              description={
                <FormattedMessage defaultMessage="Assistant mode is disabled by default. This is a new experimental feature." />
              }
              checked={assistantModeEnabled}
              onChange={handleAssistantModeToggle}
              ariaLabel={intl.formatMessage({
                defaultMessage: "Assistant mode",
              })}
            />

            <ToggleRow
              title={<FormattedMessage defaultMessage="Power mode" />}
              description={
                <FormattedMessage defaultMessage="Allow the assistant to run terminal commands on your behalf. This is a temporary guardrail that will be removed in a future update. Restart mausVoice to apply changes." />
              }
              checked={powerModeEnabled}
              onChange={handlePowerModeToggle}
              ariaLabel={intl.formatMessage({
                defaultMessage: "Power mode",
              })}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleClose}>
            <FormattedMessage defaultMessage="Done" />
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

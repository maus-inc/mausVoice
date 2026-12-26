import {
  Box,
  Button,
  Chip,
  FormControl,
  IconButton,
  Tooltip,
  MenuItem,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ContextMenuProvider } from "../components/common/ContextMenu";
import { usePrewarmDashboardKeycap } from "../components/common/keycap3d.prewarm";
import { AppViewport } from "../components/root/AppViewport";
import { RootConfetti } from "../components/root/RootConfetti";
import { RootDialogs } from "../components/root/RootDialogs";
import { ClearLocalDataDialog } from "../components/settings/ClearLocalDataDialog";
import { ChangelogDialog } from "../components/root/ChangelogDialog";
import { GpuMigrationDialog } from "../components/root/GpuMigrationDialog";
import { PromptLeave } from "../components/common/PromptLeave";
import { ToolPermissionPrompt } from "../components/common/ToolPermissionPrompt";
import type { ToolPermission } from "@maus-inc/types";
import { ElevationDeclinedDialog } from "../components/root/ElevationDeclinedDialog";
import { UpdateDialog } from "../components/root/UpdateDialog";
import { SnackbarEmitter } from "../components/root/SnackbarEmitter";
import { VoiceTypingTipSideEffects } from "../components/root/VoiceTypingTipSideEffects";
import {
  applyPreviewScenario,
  getActivePreviewScenario,
  simulateDictation,
} from "./runtime";
import {
  PREVIEW_SCENARIO_DEFINITIONS,
  isPreviewScenarioId,
  type PreviewScenarioId,
} from "./scenarios";

const getScenario = (search: string): PreviewScenarioId => {
  const requested = new URLSearchParams(search).get("scenario");
  return isPreviewScenarioId(requested)
    ? requested
    : getActivePreviewScenario();
};

// Seeds a reproducible capture state.
const getPopupOverride = (search: string): boolean | undefined => {
  const requested = new URLSearchParams(search).get("previewPopup");
  if (requested === "shown") return true;
  if (requested === "hidden") return false;
  return undefined;
};

const PreviewToolbar = () => {
  const cardId = useId();
  const intl = useIntl();
  const location = useLocation();
  const navigate = useNavigate();
  const [visible, setVisible] = useState(
    () => getPopupOverride(location.search) ?? false,
  );
  const lastOverride = useRef(getPopupOverride(location.search));
  useEffect(() => {
    const seeded = getPopupOverride(location.search);
    // Seed only when the parameter changes, never on unrelated search updates.
    if (seeded !== lastOverride.current) {
      lastOverride.current = seeded;
      setVisible((prev) => seeded ?? prev);
    }
  }, [location.search]);
  const label = visible
    ? intl.formatMessage({ defaultMessage: "Hide preview popup" })
    : intl.formatMessage({ defaultMessage: "Show preview popup" });
  const scenario = getScenario(location.search);
  const parameters = useMemo(
    () => new URLSearchParams(location.search),
    [location.search],
  );

  const selectScenario = (nextScenario: PreviewScenarioId) => {
    applyPreviewScenario(nextScenario);
    parameters.set("scenario", nextScenario);
    navigate(
      {
        pathname: location.pathname,
        search: parameters.toString(),
      },
      { replace: true },
    );
  };

  return (
    <Stack
      data-preview-toolbar
      sx={{
        position: "fixed",
        right: (theme) => theme.spacing(2),
        bottom: (theme) => theme.spacing(2),
        // Keep preview-only controls behind modal surfaces so they cannot cover
        // dialog actions in captures or steal interaction from the real UI.
        zIndex: (theme) => theme.zIndex.modal - 2,
        maxWidth: (theme) => `calc(100vw - ${theme.spacing(4)})`,
        alignItems: "flex-end",
        gap: 1,
      }}
    >
      {visible && (
        <Box
          id={cardId}
          sx={{
            p: 2,
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            bgcolor: "background.paper",
            boxShadow: 6,
            maxWidth: "100%",
          }}
        >
          <Stack
            direction="row"
            spacing={1}
            sx={{ alignItems: "center", flexWrap: "wrap", gap: 1 }}
          >
            <Chip
              label={<FormattedMessage defaultMessage="Browser preview" />}
              color="primary"
              size="small"
              variant="outlined"
            />
            <FormControl
              size="small"
              sx={{ minWidth: (theme) => theme.spacing(19) }}
            >
              <Select
                value={scenario}
                inputProps={{
                  "aria-label": intl.formatMessage({
                    defaultMessage: "Preview scenario",
                  }),
                }}
                onChange={(event) =>
                  selectScenario(event.target.value as PreviewScenarioId)
                }
              >
                {PREVIEW_SCENARIO_DEFINITIONS.map((definition) => (
                  <MenuItem key={definition.id} value={definition.id}>
                    {definition.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <Button size="small" onClick={() => selectScenario(scenario)}>
              <FormattedMessage defaultMessage="Reset data" />
            </Button>
            <Button size="small" onClick={simulateDictation}>
              <FormattedMessage defaultMessage="Simulate a dictation" />
            </Button>
          </Stack>
          <Typography
            variant="caption"
            sx={{ display: "block", mt: 0.65, color: "text.secondary" }}
          >
            {
              PREVIEW_SCENARIO_DEFINITIONS.find((item) => item.id === scenario)
                ?.description
            }
          </Typography>
        </Box>
      )}
      <Tooltip title={label}>
        <IconButton
          aria-label={label}
          aria-expanded={visible}
          aria-controls={visible ? cardId : undefined}
          onClick={() => setVisible((value) => !value)}
          sx={{
            bgcolor: "background.paper",
            minWidth: (theme) => theme.spacing(5.5),
            minHeight: (theme) => theme.spacing(5.5),
          }}
        >
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </IconButton>
      </Tooltip>
    </Stack>
  );
};

/**
 * Routed shell for the browser-only entry point. It intentionally excludes
 * Root's window, microphone, sidecar, permission polling, and native startup
 * effects while retaining production dialogs, snackbar feedback, and pages.
 */
const CapturePromptLeave = () => (
  <>
    <PromptLeave when />
    <Link
      to="/dashboard/transcriptions"
      data-testid="capture-prompt-leave-link"
    >
      Leave
    </Link>
  </>
);

const CAPTURE_PERMISSION: ToolPermission = {
  id: "capture",
  toolId: "run_terminal",
  params: { command: "ls -la" },
  status: "pending",
  conversationId: "capture",
  createdAt: 0,
};

const CaptureToolPermission = () => (
  <ToolPermissionPrompt
    permission={CAPTURE_PERMISSION}
    onAllow={() => {}}
    onDeny={() => {}}
    onAlwaysAllow={() => {}}
  />
);

const CaptureChangelog = () => {
  const [open, setOpen] = useState(true);
  return <ChangelogDialog open={open} onClose={() => setOpen(false)} />;
};

const CaptureGpuMigration = () => {
  const [open, setOpen] = useState(true);
  return <GpuMigrationDialog open={open} onClose={() => setOpen(false)} />;
};

export const PreviewRoot = () => {
  usePrewarmDashboardKeycap();
  const captureDialog = new URLSearchParams(window.location.search).get(
    "previewDialog",
  );

  return (
    <ContextMenuProvider>
      <AppViewport>
        <RootConfetti />
        <SnackbarEmitter />
        <VoiceTypingTipSideEffects />
        <RootDialogs />
        <ClearLocalDataDialog />
        {captureDialog === "elevation-declined" && <ElevationDeclinedDialog />}
        {captureDialog === "update" && <UpdateDialog />}
        {captureDialog === "changelog" && <CaptureChangelog />}
        {captureDialog === "gpu-migration" && <CaptureGpuMigration />}
        {captureDialog === "prompt-leave" && <CapturePromptLeave />}
        {captureDialog === "tool-permission" && <CaptureToolPermission />}
        <Outlet />
        <PreviewToolbar />
      </AppViewport>
    </ContextMenuProvider>
  );
};

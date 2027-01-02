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
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { ContextMenuProvider } from "../components/common/ContextMenu";
import { usePrewarmDashboardKeycap } from "../components/common/keycap3d.prewarm";
import { AppViewport } from "../components/root/AppViewport";
import { RootConfetti } from "../components/root/RootConfetti";
import { RootDialogs } from "../components/root/RootDialogs";
// The production root mounts the update dialog from AppWithLoading, which the
// preview does not run. Mounting it here is what lets a scenario capture the
// dialog instead of leaving the update lifecycle half reviewable.
import { UpdateDialog } from "../components/root/UpdateDialog";
import { ClearLocalDataDialog } from "../components/settings/ClearLocalDataDialog";
import { SnackbarEmitter } from "../components/root/SnackbarEmitter";
import { PendingHistoryAnnouncer } from "../components/transcriptions/PendingHistoryRow";
import { VoiceTypingTipSideEffects } from "../components/root/VoiceTypingTipSideEffects";
import {
  applyPreviewScenario,
  getActivePreviewScenario,
  simulateDictation,
  simulateInFlightSave,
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
      sx={{
        position: "fixed",
        right: (theme) => theme.spacing(2),
        bottom: (theme) => theme.spacing(2),
        zIndex: "tooltip",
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
            <Button size="small" onClick={simulateInFlightSave}>
              <FormattedMessage defaultMessage="Simulate a save in flight" />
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
export const PreviewRoot = () => {
  usePrewarmDashboardKeycap();

  return (
    <ContextMenuProvider>
      <AppViewport>
        <RootConfetti />
        <SnackbarEmitter />
        <PendingHistoryAnnouncer />
        <VoiceTypingTipSideEffects />
        <RootDialogs />
        <UpdateDialog />
        <ClearLocalDataDialog />
        <Outlet />
        <PreviewToolbar />
      </AppViewport>
    </ContextMenuProvider>
  );
};

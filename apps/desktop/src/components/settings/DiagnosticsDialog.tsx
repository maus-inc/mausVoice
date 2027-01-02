import { ArrowUpRight, Download } from "lucide-react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
  Typography,
} from "@mui/material";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { appLogDir } from "@tauri-apps/api/path";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar, showSnackbar } from "../../actions/app.actions";
import { logMicrophoneReadiness } from "../../actions/native.actions";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { useAsyncData } from "../../hooks/async.hooks";
import { produceAppState, useAppStore } from "../../store";
import { getEffectiveStylingMode } from "../../utils/feature.utils";
import {
  getEffectivePlan,
  getIsOnTrial,
  getMyMember,
  getTrialDaysRemaining,
} from "../../utils/member.utils";
import {
  getAgentModePrefs,
  getGenerativePrefs,
  getMyEffectiveUserId,
  getMyUser,
  getTranscriptionPrefs,
} from "../../utils/user.utils";
import {
  compactDialogContainerQuery,
  compactDialogQuery,
} from "../../styles/viewport";

function useDiagnosticsData() {
  const version = useAsyncData(getVersion, []);

  const storeData = useAppStore((state) => {
    const user = getMyUser(state);
    const member = getMyMember(state);
    const userId = getMyEffectiveUserId(state);
    const plan = getEffectivePlan(state);
    const isOnTrial = getIsOnTrial(state);
    const trialDaysRemaining = getTrialDaysRemaining(state);
    const transcriptionPrefs = getTranscriptionPrefs(state);
    const postProcessingPrefs = getGenerativePrefs(state);
    const agentModePrefs = getAgentModePrefs(state);
    const stylingMode = getEffectiveStylingMode(state);
    const settings = state.settings;

    return {
      userId,
      userName: user?.name ?? "Guest",
      userEmail: state.auth?.email ?? null,
      plan,
      isOnTrial,
      trialDaysRemaining,
      memberPlan: member?.plan ?? null,
      transcriptionMode: transcriptionPrefs.mode,
      postProcessingMode: postProcessingPrefs.mode,
      agentMode: agentModePrefs.mode,
      stylingMode,
      autoLaunchEnabled: settings.autoLaunchEnabled,
      transcriptionModelSize: settings.aiTranscription.modelSize,
      transcriptionDevice: settings.aiTranscription.device,
    };
  });

  return { version, ...storeData };
}

function buildDiagnosticsText(
  data: ReturnType<typeof useDiagnosticsData>,
): string {
  const lines: string[] = [
    "=== mausVoice Diagnostics ===",
    `Generated: ${new Date().toISOString()}`,
    "",
    "--- Version ---",
    `App Version: ${data.version.state === "success" ? data.version.data : "unknown"}`,
    "",
    "--- User ---",
    `User ID: ${data.userId}`,
    `Name: ${data.userName}`,
    `Email: ${data.userEmail ?? "N/A"}`,
    "",
    "--- Membership ---",
    `Plan: ${data.plan}`,
    `Member Plan: ${data.memberPlan ?? "N/A"}`,
    `On Trial: ${data.isOnTrial}`,
    `Trial Days Remaining: ${data.trialDaysRemaining ?? "N/A"}`,
    "",
    "--- Transcription ---",
    `Mode: ${data.transcriptionMode}`,
    `Model Size: ${data.transcriptionModelSize}`,
    `Device: ${data.transcriptionDevice}`,
    "",
    "--- Post Processing ---",
    `Mode: ${data.postProcessingMode}`,
    "",
    "--- Agent Mode ---",
    `Mode: ${data.agentMode}`,
    "",
    "--- Local Settings ---",
    `Styling Mode: ${data.stylingMode}`,
    `Auto Launch: ${data.autoLaunchEnabled}`,
  ];

  return lines.join("\n");
}

type InfoRowProps = {
  label: string;
  value: string;
};

const InfoRow = ({ label, value }: InfoRowProps) => (
  <Stack
    direction="row"
    spacing={2}
    sx={{
      justifyContent: "space-between",
    }}
  >
    <Typography
      variant="body2"
      sx={{
        color: "text.secondary",
      }}
    >
      {label}
    </Typography>
    <Typography
      variant="body2"
      sx={{
        fontWeight: 500,
        minWidth: 0,
        overflowWrap: "anywhere",
        textAlign: "right",
      }}
    >
      {value}
    </Typography>
  </Stack>
);

const SectionTitle = ({ children }: { children: React.ReactNode }) => (
  <Typography
    component="h3"
    variant="subtitle2"
    sx={{
      fontWeight: 700,
      pt: 2,
      mb: 0.5,
    }}
  >
    {children}
  </Typography>
);

export const DiagnosticsDialog = () => {
  const titleId = useId();
  const open = useAppStore((state) => state.settings.diagnosticsDialogOpen);
  const data = useDiagnosticsData();
  const intl = useIntl();
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);
  const contentRef = useRef<HTMLDivElement>(null);

  const handleClose = () => {
    produceAppState((draft) => {
      draft.settings.diagnosticsDialogOpen = false;
    });
  };

  const handleDownload = async () => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    contentRef.current?.focus();
    setExporting(true);
    try {
      // Written to the log before the bundle is collected, so the export carries
      // whether the microphone was held and what the last capture start spent
      // its time on. Best effort: a failure here must not block the export.
      await logMicrophoneReadiness();
      const diagnosticsInfo = buildDiagnosticsText(data);
      const saved = await invoke<boolean>("export_diagnostics", {
        diagnosticsInfo,
      });
      if (saved) {
        showSnackbar(
          intl.formatMessage({
            defaultMessage: "Diagnostics exported successfully",
          }),
        );
      }
    } catch (error) {
      console.error("Diagnostics export failed", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Could not export the diagnostics bundle. Try again.",
        }),
      );
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  const version = data.version.state === "success" ? data.version.data : "...";

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      fullWidth
      maxWidth="xs"
      aria-labelledby={titleId}
      slotProps={{
        paper: {
          sx: {
            containerType: "inline-size",
            [compactDialogContainerQuery]: {
              "& .MuiDialogTitle-root": { flexWrap: "wrap", gap: 1 },
              "& .MuiDialogContent-root": {
                flex: "0 0 auto",
                overflow: "visible",
              },
              "& .MuiDialogActions-root": {
                flexDirection: "column",
                alignItems: "stretch",
                "& > :not(style) ~ :not(style)": { ml: 0, mt: 1 },
              },
            },
            [compactDialogQuery]: {
              m: 1.5,
              width: "calc(100% - 24px)",
              maxHeight: "calc(100% - 24px)",
            },
          },
        },
      }}
    >
      <DialogTitle
        id={`${titleId}-wrapper`}
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          [compactDialogQuery]: {
            px: 2,
            py: 1,
            fontSize: "1.125rem",
            lineHeight: 1.25,
          },
        }}
      >
        <span id={titleId}>
          <FormattedMessage defaultMessage="Diagnostics" />
        </span>
        <Link
          component="button"
          variant="body2"
          underline="hover"
          onClick={async () => {
            try {
              const dir = await appLogDir();
              await revealItemInDir(dir);
            } catch (error) {
              showErrorSnackbar(error);
            }
          }}
          sx={{ display: "flex", alignItems: "center", gap: 0.5 }}
        >
          <FormattedMessage defaultMessage="Open logs folder" />
          <ArrowUpRight size={14} strokeWidth={1.9} />
        </Link>
      </DialogTitle>
      <DialogContent
        ref={contentRef}
        role="region"
        aria-labelledby={titleId}
        tabIndex={0}
        sx={{ minWidth: "min(400px, 100%)" }}
      >
        <Stack spacing={0.5}>
          <Typography variant="body2" sx={{ color: "text.secondary", pt: 1 }}>
            <FormattedMessage defaultMessage="The support bundle includes account details and logs. Review it before sharing." />
          </Typography>
          <Typography variant="body2" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Logs that are not valid UTF-8 are omitted from the bundle." />
          </Typography>
          <SectionTitle>
            <FormattedMessage defaultMessage="Version" />
          </SectionTitle>
          <InfoRow
            label={intl.formatMessage({ defaultMessage: "App version" })}
            value={version}
          />

          <SectionTitle>
            <FormattedMessage defaultMessage="User" />
          </SectionTitle>
          <InfoRow
            label={intl.formatMessage({ defaultMessage: "User ID" })}
            value={data.userId}
          />

          <SectionTitle>
            <FormattedMessage defaultMessage="Processing" />
          </SectionTitle>
          <InfoRow
            label={intl.formatMessage({ defaultMessage: "Transcription" })}
            value={data.transcriptionMode}
          />
          <InfoRow
            label={intl.formatMessage({ defaultMessage: "Post processing" })}
            value={data.postProcessingMode}
          />
          <InfoRow
            label={intl.formatMessage({ defaultMessage: "Agent mode" })}
            value={data.agentMode}
          />
          <InfoRow
            label={intl.formatMessage({ defaultMessage: "Styling mode" })}
            value={data.stylingMode}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose}>
          <FormattedMessage defaultMessage="Close" />
        </Button>
        <Button
          variant="contained"
          startIcon={
            exporting ? undefined : <Download size={20} strokeWidth={1.9} />
          }
          onClick={handleDownload}
          disabled={exporting}
          aria-busy={exporting}
        >
          {exporting ? (
            <BusyButtonLabel>
              <FormattedMessage defaultMessage="Download" />
            </BusyButtonLabel>
          ) : (
            <FormattedMessage defaultMessage="Download" />
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

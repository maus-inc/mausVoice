import { Box, LinearProgress, Stack, Typography } from "@mui/material";
import { Check } from "lucide-react";
import type { ReactElement } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { RADIUS_CIRCLE } from "../../styles/radii";
import type { BackupProgressState } from "../../types/backup.types";

export type { BackupProgressState } from "../../types/backup.types";

const STAGE_LABELS: Record<string, ReactElement> = {
  preparing: <FormattedMessage defaultMessage="Gathering your data" />,
  database: (
    <FormattedMessage defaultMessage="Gathering history and preferences" />
  ),
  recordings: <FormattedMessage defaultMessage="Gathering recordings" />,
  assets: <FormattedMessage defaultMessage="Gathering files" />,
  models: <FormattedMessage defaultMessage="Gathering downloaded models" />,
  credentials: <FormattedMessage defaultMessage="Protecting stored keys" />,
  encrypting: <FormattedMessage defaultMessage="Encrypting the file" />,
  verifying: <FormattedMessage defaultMessage="Checking the file" />,
  finalizing: <FormattedMessage defaultMessage="Finishing the file" />,
  decrypting: <FormattedMessage defaultMessage="Opening the file" />,
  validating: <FormattedMessage defaultMessage="Checking the backup" />,
  restoring: <FormattedMessage defaultMessage="Replacing your data" />,
};

type Phase = {
  label: ReactElement;
  stages: string[];
};

const CREATE_PHASES: Phase[] = [
  {
    label: <FormattedMessage defaultMessage="Gather your data" />,
    stages: [
      "preparing",
      "database",
      "recordings",
      "assets",
      "models",
      "credentials",
    ],
  },
  {
    label: <FormattedMessage defaultMessage="Encrypt the file" />,
    stages: ["encrypting"],
  },
  {
    label: <FormattedMessage defaultMessage="Check the file" />,
    stages: ["verifying", "finalizing"],
  },
];

const RESTORE_PHASES: Phase[] = [
  {
    label: <FormattedMessage defaultMessage="Open the backup" />,
    stages: ["decrypting", "validating"],
  },
  {
    label: <FormattedMessage defaultMessage="Replace your data" />,
    stages: ["restoring"],
  },
];

const RESTORE_STAGES = new Set(RESTORE_PHASES.flatMap((phase) => phase.stages));

const BackupStageLabel = ({ stage }: { stage: string }) =>
  STAGE_LABELS[stage] ?? <FormattedMessage defaultMessage="Working" />;

const PhaseMark = ({ status }: { status: "done" | "current" | "pending" }) => {
  if (status === "done") {
    return (
      <Box
        aria-hidden
        sx={{
          width: 16,
          height: 16,
          borderRadius: RADIUS_CIRCLE,
          display: "grid",
          placeItems: "center",
          bgcolor: "text.primary",
          color: "level1",
          flexShrink: 0,
        }}
      >
        <Check size={11} strokeWidth={1.9} />
      </Box>
    );
  }
  return (
    <Box
      aria-hidden
      sx={{
        width: 16,
        height: 16,
        borderRadius: RADIUS_CIRCLE,
        display: "grid",
        placeItems: "center",
        border: 1,
        borderColor: status === "current" ? "text.primary" : "divider",
        flexShrink: 0,
      }}
    >
      <Box
        sx={{
          width: 5,
          height: 5,
          borderRadius: RADIUS_CIRCLE,
          bgcolor: status === "current" ? "text.primary" : "divider",
        }}
      />
    </Box>
  );
};

const phaseStatus = (
  index: number,
  currentPhase: number,
): "done" | "current" | "pending" => {
  if (index < currentPhase) return "done";
  if (index === currentPhase) return "current";
  return "pending";
};

export const BackupProgress = ({ state }: { state: BackupProgressState }) => {
  const intl = useIntl();
  const phases = RESTORE_STAGES.has(state.stage)
    ? RESTORE_PHASES
    : CREATE_PHASES;
  const currentPhase = phases.findIndex((phase) =>
    phase.stages.includes(state.stage),
  );
  const hasTotal = state.totalBytes > 0;
  const ratio = hasTotal ? state.processedBytes / state.totalBytes : Number.NaN;
  const percent = Number.isFinite(ratio)
    ? Math.min(100, Math.max(0, Math.round(ratio * 100)))
    : undefined;
  const percentLabel =
    percent === undefined
      ? undefined
      : intl.formatNumber(percent / 100, {
          style: "percent",
          maximumFractionDigits: 0,
        });

  return (
    <Stack spacing={2}>
      <Stack component="ol" spacing={1} sx={{ m: 0, p: 0, listStyle: "none" }}>
        {phases.map((phase, index) => {
          const status = phaseStatus(index, currentPhase);
          return (
            <Stack
              key={phase.stages[0]}
              component="li"
              direction="row"
              spacing={1}
              aria-current={status === "current" ? "step" : undefined}
              sx={{ alignItems: "center" }}
            >
              <PhaseMark status={status} />
              <Typography
                variant="body2"
                sx={{
                  color:
                    status === "pending" ? "text.secondary" : "text.primary",
                  fontWeight: status === "current" ? 600 : 400,
                }}
              >
                {phase.label}
              </Typography>
            </Stack>
          );
        })}
      </Stack>
      <Box>
        <Typography
          variant="body2"
          component="div"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          sx={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 2,
            color: "text.secondary",
            mb: 0.75,
          }}
        >
          <span>
            <BackupStageLabel stage={state.stage} />
          </span>
          {percentLabel !== undefined ? <span>{percentLabel}</span> : null}
        </Typography>
        <LinearProgress
          variant={percent === undefined ? "indeterminate" : "determinate"}
          value={percent}
          aria-label={intl.formatMessage({
            defaultMessage: "Progress",
          })}
          sx={{ height: 3, borderRadius: 1 }}
        />
      </Box>
    </Stack>
  );
};

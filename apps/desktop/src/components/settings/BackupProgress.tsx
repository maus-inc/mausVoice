import { Box, LinearProgress, Typography } from "@mui/material";
import type { ReactElement } from "react";
import { FormattedMessage, useIntl } from "react-intl";

export type BackupProgressState = {
  stage: string;
  processedBytes: number;
  totalBytes: number;
};

const STAGE_LABELS: Record<string, ReactElement> = {
  preparing: <FormattedMessage defaultMessage="Preparing the backup" />,
  database: (
    <FormattedMessage defaultMessage="Snapshotting history and preferences" />
  ),
  recordings: <FormattedMessage defaultMessage="Collecting recordings" />,
  assets: <FormattedMessage defaultMessage="Collecting managed files" />,
  models: <FormattedMessage defaultMessage="Collecting local models" />,
  credentials: <FormattedMessage defaultMessage="Protecting credentials" />,
  encrypting: <FormattedMessage defaultMessage="Encrypting the archive" />,
  verifying: <FormattedMessage defaultMessage="Verifying the archive" />,
  finalizing: <FormattedMessage defaultMessage="Finishing the archive" />,
  decrypting: <FormattedMessage defaultMessage="Decrypting the archive" />,
  validating: <FormattedMessage defaultMessage="Checking the archive" />,
  restoring: <FormattedMessage defaultMessage="Restoring the profile" />,
};

const BackupStageLabel = ({ stage }: { stage: string }) =>
  STAGE_LABELS[stage] ?? <FormattedMessage defaultMessage="Working" />;

export const BackupProgress = ({ state }: { state: BackupProgressState }) => {
  const intl = useIntl();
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
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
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
        sx={{ height: 4, borderRadius: 1 }}
      />
    </Box>
  );
};

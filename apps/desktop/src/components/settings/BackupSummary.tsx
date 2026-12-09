import { Alert, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type {
  BackupCountsView,
  BackupIncludedView,
} from "@maus-inc/desktop-native-apis";

type SummaryRow = {
  key: string;
  label: ReactNode;
  value: number;
};

/**
 * The one inventory both backup flows show, so a person sees the same numbers
 * before creating an archive and before replacing a profile with it.
 */
export const BackupSummary = ({
  counts,
  included,
}: {
  counts: BackupCountsView;
  included?: BackupIncludedView;
}) => {
  const intl = useIntl();
  const rows: SummaryRow[] = [
    {
      key: "transcriptions",
      label: <FormattedMessage defaultMessage="Transcriptions" />,
      value: counts.transcriptions,
    },
    {
      key: "recordings",
      label: <FormattedMessage defaultMessage="Recordings" />,
      value: counts.recordings,
    },
    {
      key: "dictionary",
      label: <FormattedMessage defaultMessage="Dictionary terms" />,
      value: counts.dictionaryTerms,
    },
    {
      key: "styles",
      label: <FormattedMessage defaultMessage="Custom writing styles" />,
      value: counts.tones,
    },
    {
      key: "conversations",
      label: <FormattedMessage defaultMessage="Conversations" />,
      value: counts.conversations,
    },
    {
      key: "chatMessages",
      label: <FormattedMessage defaultMessage="Chat messages" />,
      value: counts.chatMessages,
    },
    {
      key: "apiKeys",
      label: <FormattedMessage defaultMessage="Stored API keys" />,
      value: counts.apiKeys,
    },
    {
      key: "devices",
      label: <FormattedMessage defaultMessage="Paired devices" />,
      value: counts.pairedDevices,
    },
    {
      key: "appTargets",
      label: <FormattedMessage defaultMessage="App targets" />,
      value: counts.appTargets,
    },
    {
      key: "hotkeys",
      label: <FormattedMessage defaultMessage="Hotkeys" />,
      value: counts.hotkeys,
    },
    {
      key: "dailyActivity",
      label: <FormattedMessage defaultMessage="Days with activity" />,
      value: counts.dailyActivityDays,
    },
  ];
  return (
    <Stack spacing={1}>
      {rows.map((row) => (
        <Stack
          key={row.key}
          direction="row"
          spacing={2}
          sx={{ justifyContent: "space-between" }}
        >
          <Typography variant="body2" sx={{ color: "text.secondary" }}>
            {row.label}
          </Typography>
          <Typography variant="body2">
            {intl.formatNumber(row.value)}
          </Typography>
        </Stack>
      ))}
      {included?.models ? (
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="Downloaded models are included." />
        </Typography>
      ) : (
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="Downloaded models are not included. mausVoice downloads them if needed after restoring." />
        </Typography>
      )}
      {counts.missingRecordings > 0 ? (
        <Alert severity="warning" variant="outlined" sx={{ py: 0.5 }}>
          <FormattedMessage
            defaultMessage="{count, plural, one {# recording was already missing when this backup was made.} other {# recordings were already missing when this backup was made.}}"
            values={{ count: counts.missingRecordings }}
          />
        </Alert>
      ) : null}
    </Stack>
  );
};

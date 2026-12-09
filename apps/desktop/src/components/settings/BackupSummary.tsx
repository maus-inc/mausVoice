import { Alert, Box, Stack, Typography } from "@mui/material";
import { HardDrive } from "lucide-react";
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
 *
 * This is data inside a dialog, not a settings list: two columns, no card and
 * no cast. Eleven one-line rows in a single column pushed the one fact that
 * matters (what is inside) into a wall.
 */
export const BackupSummary = ({
  counts,
  included,
}: {
  counts: BackupCountsView;
  included: BackupIncludedView;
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
    <Stack spacing={2}>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
          columnGap: 4,
          rowGap: 0.75,
        }}
      >
        {rows.map((row) => (
          <Stack
            key={row.key}
            direction="row"
            spacing={2}
            sx={{ justifyContent: "space-between", minWidth: 0 }}
          >
            <Typography
              variant="body2"
              sx={{ color: "text.secondary", minWidth: 0 }}
            >
              {row.label}
            </Typography>
            <Typography variant="body2" sx={{ flexShrink: 0 }}>
              {intl.formatNumber(row.value)}
            </Typography>
          </Stack>
        ))}
      </Box>
      <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
        <Box
          aria-hidden
          sx={{
            display: "flex",
            flexShrink: 0,
            mt: "2px",
            color: "text.secondary",
          }}
        >
          <HardDrive size={16} strokeWidth={1.9} />
        </Box>
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          {included.models ? (
            <FormattedMessage defaultMessage="Downloaded models are included." />
          ) : (
            <FormattedMessage defaultMessage="Downloaded models are not included. mausVoice downloads them if needed after restoring." />
          )}
        </Typography>
      </Stack>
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

import { Box, Stack, Typography } from "@mui/material";
import { HardDrive } from "lucide-react";
import { useId, type ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type {
  BackupCountsView,
  BackupIncludedView,
} from "@maus-inc/desktop-native-apis";
import { BackupWarningAlert } from "./BackupWarningAlert";

type SummaryRow = {
  key: string;
  label: ReactNode;
  value: number;
};

type SummaryGroup = {
  key: string;
  title: ReactNode;
  rows: SummaryRow[];
};

const SummaryGroup = ({
  title,
  rows,
}: {
  title: ReactNode;
  rows: SummaryRow[];
}) => {
  const intl = useIntl();
  const headingId = useId();
  return (
    <Box component="section" aria-labelledby={headingId}>
      <Typography
        id={headingId}
        variant="subtitle2"
        component="h4"
        sx={{ display: "block", fontWeight: 700, color: "text.secondary" }}
      >
        {title}
      </Typography>
      <Stack spacing={0.75} sx={{ mt: 1 }}>
        {rows.map((row) => (
          <Stack
            key={row.key}
            direction="row"
            spacing={1}
            sx={{ justifyContent: "space-between", minWidth: 0 }}
          >
            <Typography
              variant="body2"
              sx={{ color: "text.secondary", minWidth: 0 }}
            >
              {row.label}
            </Typography>
            <Typography
              variant="body2"
              sx={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}
            >
              {intl.formatNumber(row.value)}
            </Typography>
          </Stack>
        ))}
      </Stack>
    </Box>
  );
};

/**
 * The one inventory both backup flows show, so a person sees the same numbers
 * before creating an archive and before replacing a profile with it.
 *
 * The counts are grouped by what they describe. A flat list of eleven equal
 * rows made the history, the library and the setup read as one wall, which is
 * the opposite of what a person checking a backup needs.
 */
export const BackupSummary = ({
  counts,
  included,
}: {
  counts: BackupCountsView;
  included: BackupIncludedView;
}) => {
  const groups: SummaryGroup[] = [
    {
      key: "history",
      title: <FormattedMessage defaultMessage="History" />,
      rows: [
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
          key: "dailyActivity",
          label: <FormattedMessage defaultMessage="Days with activity" />,
          value: counts.dailyActivityDays,
        },
      ],
    },
    {
      key: "library",
      title: <FormattedMessage defaultMessage="Library" />,
      rows: [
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
      ],
    },
    {
      key: "setup",
      title: <FormattedMessage defaultMessage="Setup" />,
      rows: [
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
      ],
    },
  ];
  return (
    <Stack spacing={2}>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: {
            xs: "1fr",
            sm: "repeat(3, minmax(0, 1fr))",
          },
          columnGap: 3,
          rowGap: 2,
        }}
      >
        {groups.map((group) => (
          <SummaryGroup key={group.key} title={group.title} rows={group.rows} />
        ))}
      </Box>
      <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
        <Box
          aria-hidden
          sx={{
            display: "flex",
            flexShrink: 0,
            mt: 0.25,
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
        <BackupWarningAlert sx={{ py: 0.5 }}>
          <FormattedMessage
            defaultMessage="{count, plural, one {# recording was already missing when this backup was made.} other {# recordings were already missing when this backup was made.}}"
            values={{ count: counts.missingRecordings }}
          />
        </BackupWarningAlert>
      ) : null}
    </Stack>
  );
};

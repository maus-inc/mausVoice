import { Box, Divider, Stack, Typography } from "@mui/material";
import { HardDrive, TriangleAlert } from "lucide-react";
import { useId, type ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type {
  BackupCountsView,
  BackupIncludedView,
} from "@maus-inc/desktop-native-apis";
import { visuallyHidden } from "../../styles/a11y";
import { formatBytes } from "../../utils/format-bytes.utils";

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
        variant="labelSmall"
        component="h4"
        sx={{ display: "block", color: "text.secondary", fontWeight: 600 }}
      >
        {title}
      </Typography>
      <Stack spacing={0.5} sx={{ mt: 1 }}>
        {rows.map((row) => (
          <Stack
            key={row.key}
            direction="row"
            spacing={1}
            sx={{ justifyContent: "space-between", minWidth: 0 }}
          >
            <Typography
              variant="bodySmall"
              sx={{ color: "text.secondary", minWidth: 0 }}
            >
              {row.label}
            </Typography>
            <Typography
              variant="bodySmall"
              sx={{
                flexShrink: 0,
                fontWeight: 600,
                fontVariantNumeric: "tabular-nums",
              }}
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
 * The counts sit in one quiet card instead of a flat wall of rows. The groups
 * answer what is inside, and the size in the header answers how much it costs
 * to move.
 */
export const BackupSummary = ({
  counts,
  included,
  sizeBytes,
  header,
  showMissingRecordings = true,
}: {
  counts: BackupCountsView;
  included: BackupIncludedView;
  sizeBytes?: number;
  header?: ReactNode;
  showMissingRecordings?: boolean;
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
          label: <FormattedMessage defaultMessage="Active days" />,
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
          label: <FormattedMessage defaultMessage="Style presets" />,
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
    <Box
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        bgcolor: "level2",
        px: 2,
        py: 1.5,
      }}
    >
      {header ? (
        <>
          <Typography component="h3" sx={visuallyHidden}>
            <FormattedMessage defaultMessage="In this backup" />
          </Typography>
          {header}
          <Divider sx={{ my: 1.5 }} />
        </>
      ) : (
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: "center", mb: 1.5 }}
        >
          <Box aria-hidden sx={{ display: "flex", color: "text.secondary" }}>
            <HardDrive size={18} strokeWidth={1.9} />
          </Box>
          <Typography variant="titleSmall" component="h3" sx={{ flex: 1 }}>
            <FormattedMessage defaultMessage="In this backup" />
          </Typography>
          {sizeBytes !== undefined ? (
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              {formatBytes(sizeBytes)}
            </Typography>
          ) : null}
        </Stack>
      )}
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
      {showMissingRecordings && counts.missingRecordings > 0 ? (
        <Stack
          role="status"
          direction="row"
          spacing={1}
          sx={{
            mt: 1.5,
            alignItems: "flex-start",
            border: 1,
            borderStyle: "dashed",
            borderColor: "divider",
            borderRadius: 1,
            px: 1.5,
            py: 1,
          }}
        >
          <Box
            aria-hidden
            sx={{ color: "warning.main", flexShrink: 0, mt: "2px" }}
          >
            <TriangleAlert size={16} strokeWidth={1.9} />
          </Box>
          <Typography variant="bodySmall" sx={{ color: "text.secondary" }}>
            <FormattedMessage
              defaultMessage="{count, plural, one {# recording was already missing when this backup was made.} other {# recordings were already missing when this backup was made.}}"
              values={{ count: counts.missingRecordings }}
            />
          </Typography>
        </Stack>
      ) : null}
      <Typography
        variant="caption"
        sx={{ display: "block", mt: 1.25, color: "text.secondary" }}
      >
        {included.models ? (
          <FormattedMessage defaultMessage="Downloaded models are included." />
        ) : (
          <FormattedMessage defaultMessage="Downloaded models are not included. mausVoice downloads them if needed after restoring." />
        )}
      </Typography>
    </Box>
  );
};

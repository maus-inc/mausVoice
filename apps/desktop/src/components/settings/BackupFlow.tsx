import { Box, LinearProgress, Stack, Typography } from "@mui/material";
import {
  Check,
  CircleAlert,
  CircleCheck,
  FileArchive,
  Info,
  TriangleAlert,
} from "lucide-react";
import { Children, type ReactNode, type Ref } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import type { BackupPreview } from "@maus-inc/desktop-native-apis";
import { RADIUS_CIRCLE } from "../../styles/radii";
import { formatBytes } from "../../utils/format-bytes.utils";
import { BackupProgress, type BackupProgressState } from "./BackupProgress";

type BackupStepRailProps = {
  steps: string[];
  active: number;
};

const stepBorderColor = (done: boolean, current: boolean): string => {
  if (done) return "transparent";
  if (current) return "text.primary";
  return "divider";
};

const BackupStepMark = ({
  index,
  done,
  current,
}: {
  index: number;
  done: boolean;
  current: boolean;
}) => (
  <Box
    aria-hidden
    sx={{
      width: 18,
      height: 18,
      borderRadius: RADIUS_CIRCLE,
      display: "grid",
      placeItems: "center",
      flexShrink: 0,
      border: 1,
      borderColor: stepBorderColor(done, current),
      bgcolor: done ? "text.primary" : "transparent",
      color: done ? "level1" : "text.secondary",
    }}
  >
    {done ? (
      <Check size={12} strokeWidth={1.9} />
    ) : (
      <Typography variant="caption" sx={{ lineHeight: 1 }}>
        {index + 1}
      </Typography>
    )}
  </Box>
);

const BackupStep = ({
  label,
  index,
  active,
}: {
  label: string;
  index: number;
  active: number;
}) => {
  const done = index < active;
  const current = index === active;
  return (
    <>
      {index > 0 ? (
        <Box
          component="li"
          aria-hidden
          sx={{
            display: "block",
            width: 16,
            height: 1,
            bgcolor: "divider",
            flexShrink: 0,
          }}
        />
      ) : null}
      <Box
        component="li"
        aria-current={current ? "step" : undefined}
        sx={{ display: "flex", alignItems: "center", gap: 0.75 }}
      >
        <BackupStepMark index={index} done={done} current={current} />
        <Typography
          variant="labelSmall"
          sx={{
            color: current ? "text.primary" : "text.secondary",
            fontWeight: current ? 600 : 500,
            whiteSpace: "nowrap",
          }}
        >
          {label}
        </Typography>
      </Box>
    </>
  );
};

/**
 * The two-step frame both backup flows share. A step is a place in the task,
 * not a progress bar, so it stays visible while the body changes underneath it.
 */
export const BackupStepRail = ({ steps, active }: BackupStepRailProps) => {
  const intl = useIntl();
  return (
    <Box
      component="ol"
      aria-label={intl.formatMessage({ defaultMessage: "Backup steps" })}
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        m: 0,
        p: 0,
        listStyle: "none",
        flexWrap: "wrap",
      }}
    >
      {steps.map((label, index) => (
        <BackupStep key={label} label={label} index={index} active={active} />
      ))}
    </Box>
  );
};

export const BackupFlowHeader = ({
  title,
  description,
  headingRef,
}: {
  title: ReactNode;
  description: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}) => (
  <Stack spacing={0.75}>
    <Typography
      ref={headingRef}
      variant="titleMedium"
      component="h2"
      tabIndex={-1}
      sx={{ outline: "none" }}
    >
      {title}
    </Typography>
    <Typography variant="body2" sx={{ color: "text.secondary" }}>
      {description}
    </Typography>
  </Stack>
);

type NoticeTone = "info" | "success" | "warning" | "error";

const NOTICE_TONES: Record<
  NoticeTone,
  { icon: typeof Info; color: string; role: "status" | "alert" }
> = {
  info: { icon: Info, color: "text.secondary", role: "status" },
  success: { icon: CircleCheck, color: "success.main", role: "status" },
  warning: { icon: TriangleAlert, color: "warning.main", role: "status" },
  error: { icon: CircleAlert, color: "error.main", role: "alert" },
};

const BackupNoticeTitle = ({
  title,
  titleRef,
}: {
  title: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
}) =>
  title ? (
    <Typography
      ref={titleRef}
      variant="titleSmall"
      component="h3"
      tabIndex={titleRef ? -1 : undefined}
      sx={{ fontWeight: 600, outline: "none" }}
    >
      {title}
    </Typography>
  ) : null;

/**
 * One quiet notice shape for every state a backup flow reports. Separate
 * warning, error and info alerts gave each state its own border and colour,
 * which made the dialog look assembled from whatever component was nearest.
 */
export const BackupNotice = ({
  tone = "info",
  title,
  titleRef,
  children,
}: {
  tone?: NoticeTone;
  title?: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) => {
  const { icon: Icon, color, role } = NOTICE_TONES[tone];
  return (
    <Box
      role={role}
      sx={{
        display: "flex",
        alignItems: "flex-start",
        gap: 1.5,
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        bgcolor: "level1",
        px: 1.5,
        py: 1.25,
      }}
    >
      <Box aria-hidden sx={{ color, flexShrink: 0, mt: "1px" }}>
        <Icon size={18} strokeWidth={1.9} />
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <BackupNoticeTitle title={title} titleRef={titleRef} />
        <Typography
          variant="body2"
          component="div"
          sx={{ color: "text.secondary", mt: title ? 0.25 : 0 }}
        >
          {children}
        </Typography>
      </Box>
    </Box>
  );
};

export const BackupNoticeList = ({ items }: { items: ReactNode[] }) => (
  <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2 }}>
    {Children.map(items, (item) => (
      <li>{item}</li>
    ))}
  </Box>
);

export const BackupCoverageList = ({ items }: { items: ReactNode[] }) => (
  <Box
    sx={{
      display: "grid",
      gridTemplateColumns: { xs: "1fr", sm: "repeat(2, minmax(0, 1fr))" },
      gap: 1,
    }}
  >
    {Children.map(items, (item) => (
      <Stack direction="row" spacing={1} sx={{ minWidth: 0 }}>
        <Box
          aria-hidden
          sx={{ color: "text.secondary", flexShrink: 0, mt: 0.25 }}
        >
          <Check size={16} strokeWidth={1.9} />
        </Box>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          {item}
        </Typography>
      </Stack>
    ))}
  </Box>
);

export const BackupOperationStage = ({
  title,
  description,
  state,
  indeterminateLabel,
  headingRef,
}: {
  title: ReactNode;
  description: ReactNode;
  state?: BackupProgressState | null;
  indeterminateLabel?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}) => {
  const intl = useIntl();
  return (
    <Stack spacing={3}>
      <BackupFlowHeader
        title={title}
        description={description}
        headingRef={headingRef}
      />
      {state ? (
        <BackupProgress state={state} />
      ) : (
        <Stack spacing={1}>
          <Typography
            variant="body2"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            sx={{ color: "text.secondary" }}
          >
            {indeterminateLabel ?? (
              <FormattedMessage defaultMessage="Working" />
            )}
          </Typography>
          <LinearProgress
            variant="indeterminate"
            aria-label={intl.formatMessage({ defaultMessage: "Progress" })}
            sx={{ height: 3, borderRadius: 1 }}
          />
        </Stack>
      )}
    </Stack>
  );
};

export const BackupFooterHint = ({ children }: { children: ReactNode }) => (
  <Typography
    variant="caption"
    sx={{ color: "text.secondary", minWidth: 0, overflowWrap: "anywhere" }}
  >
    {children}
  </Typography>
);

const PLATFORM_LABELS = new Map([
  ["macos", "macOS"],
  ["windows", "Windows"],
  ["linux", "Linux"],
]);

const formatCreatedAt = (preview: BackupPreview, intl: IntlShape): string => {
  const createdAt = new Date(preview.createdAt);
  if (Number.isNaN(createdAt.getTime())) return preview.createdAt;
  return intl.formatDate(createdAt, {
    dateStyle: "medium",
    timeStyle: "short",
  });
};

const formatPlatform = (preview: BackupPreview): string =>
  PLATFORM_LABELS.get(preview.sourcePlatform) ?? preview.sourcePlatform;

/**
 * The archive identity line shared by the restore review and the preview
 * recreation. It sits in the summary card header so one surface carries both
 * what the file is and what it contains.
 */
export const BackupArchiveHeader = ({
  path,
  preview,
}: {
  path: string | null;
  preview: BackupPreview;
}) => {
  const intl = useIntl();
  return (
    <Stack direction="row" spacing={1.5} sx={{ alignItems: "flex-start" }}>
      <Box
        aria-hidden
        sx={{
          display: "flex",
          flexShrink: 0,
          color: "text.secondary",
          mt: 0.25,
        }}
      >
        <FileArchive size={18} strokeWidth={1.9} />
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography
          variant="body2"
          sx={{ fontWeight: 600, overflowWrap: "anywhere" }}
        >
          {path}
        </Typography>
        <Typography
          variant="caption"
          sx={{ display: "block", mt: 0.25, color: "text.secondary" }}
        >
          <FormattedMessage
            defaultMessage="{size} · Created {date} on {platform}, with mausVoice {version}."
            values={{
              size: formatBytes(preview.archiveSizeBytes),
              date: formatCreatedAt(preview, intl),
              platform: formatPlatform(preview),
              version: preview.appVersion,
            }}
          />
        </Typography>
      </Box>
    </Stack>
  );
};

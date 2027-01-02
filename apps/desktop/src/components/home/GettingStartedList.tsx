import { Circle, CircleCheck, Info } from "lucide-react";
import { Box, LinearProgress, Stack, Tooltip, Typography } from "@mui/material";
import dayjs from "dayjs";
import { useId, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useLocalStorage } from "../../hooks/local-storage.hooks";
import { useAppStore } from "../../store";
import { cssTransition } from "../../styles/motion";
import { FOCUS_OUTLINE_WIDTH, infoButtonFeedbackSx } from "../../styles/a11y";
import { progressBarSx } from "../common/progress-bar.styles";
import { getMyUser } from "../../utils/user.utils";
import { StorageImage } from "../common/StorageImage";

type ChecklistItem = {
  label: string;
  info: string;
  done: boolean;
  extra?: React.ReactNode;
};

function ChecklistRow({ item }: { item: ChecklistItem }) {
  const intl = useIntl();
  const infoRef = useRef<HTMLButtonElement>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  return (
    <Stack
      direction="row"
      spacing={1.5}
      sx={{
        alignItems: "center",
        py: 1.25,
        px: 0.5,
        borderRadius: 1,
        "&:hover": { bgcolor: "var(--app-palette-level1)" },
        transition: cssTransition("background-color"),
      }}
    >
      {item.done ? (
        <CircleCheck
          size={22}
          strokeWidth={1.9}
          color="var(--app-palette-chrome)"
        />
      ) : (
        <Circle
          size={22}
          strokeWidth={1.9}
          color="var(--app-palette-text-disabled)"
        />
      )}
      <Typography
        variant="body1"
        sx={{
          textDecoration: item.done ? "line-through" : "none",
          color: item.done ? "text.secondary" : "text.primary",
        }}
      >
        {item.label}
      </Typography>
      {item.extra}
      <Box sx={{ flex: 1 }} />
      <Tooltip
        title={item.info}
        arrow
        describeChild
        open={infoOpen}
        onOpen={() => setInfoOpen(true)}
        onClose={(event) => {
          if (
            event.type === "mouseleave" &&
            document.activeElement === infoRef.current
          )
            return;
          setInfoOpen(false);
        }}
      >
        <Box
          ref={infoRef}
          component="button"
          type="button"
          aria-label={intl.formatMessage(
            { defaultMessage: "More information about {item}" },
            { item: item.label },
          )}
          onClick={() => setInfoOpen(true)}
          sx={{
            display: "inline-flex",
            color: "text.disabled",
            cursor: "help",
            background: "none",
            border: 0,
            p: 0,
            borderRadius: 0.5,
            ...infoButtonFeedbackSx,
            "&:focus-visible": {
              outline: `${FOCUS_OUTLINE_WIDTH} solid`,
              outlineColor: "primary.main",
              outlineOffset: 2,
            },
          }}
        >
          <Info size={16} strokeWidth={1.9} />
        </Box>
      </Tooltip>
    </Stack>
  );
}

function AppIconBoxes({ iconPaths }: { iconPaths: (string | null)[] }) {
  const slots = [
    iconPaths[0] ?? null,
    iconPaths[1] ?? null,
    iconPaths[2] ?? null,
  ];

  return (
    <Stack direction="row" spacing={0.75}>
      {slots.map((path, i) => (
        <Box
          key={i}
          sx={{
            overflow: "hidden",
            borderRadius: 0.75,
            minWidth: 36,
            minHeight: 36,
            maxWidth: 36,
            maxHeight: 36,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            bgcolor: "level2",
            border: path ? "1.5px solid var(--app-palette-chrome)" : "none",
          }}
        >
          {path && <StorageImage path={path} size={36} />}
        </Box>
      ))}
    </Stack>
  );
}

export function GettingStartedList() {
  const intl = useIntl();
  const progressNameId = useId();
  const progressValueId = useId();
  const onboardedAt = useAppStore((state) => getMyUser(state)?.onboardedAt);
  const [isDismissed, setDismissed] = useLocalStorage(
    "mausvoice:checklist-dismissed",
    false,
  );
  const [hasAddedDictionaryWord] = useLocalStorage(
    "mausvoice:checklist-dictionary",
    false,
  );
  const [hasSelectedWritingStyle] = useLocalStorage(
    "mausvoice:checklist-writing-style",
    false,
  );
  const supportsAppDetection = useAppStore(
    (state) => state.supportsAppDetection,
  );
  const appTargetById = useAppStore((state) => state.appTargetById);

  const appTargetEntries = useMemo(
    () => Object.values(appTargetById),
    [appTargetById],
  );
  const appCount = appTargetEntries.length;
  const appsComplete = appCount >= 3;

  const iconPaths = useMemo(
    () => appTargetEntries.slice(0, 3).map((t) => t.iconPath ?? null),
    [appTargetEntries],
  );

  const checklist: ChecklistItem[] = [
    {
      label: intl.formatMessage({
        defaultMessage: "Use mausVoice in 3 different apps",
      }),
      info: intl.formatMessage({
        defaultMessage:
          "Dictate text into 3 different applications. mausVoice will detect each app automatically.",
      }),
      done: appsComplete,
      extra: <AppIconBoxes iconPaths={iconPaths} />,
    },
    {
      label: intl.formatMessage({
        defaultMessage: "Select a different writing style",
      }),
      info: intl.formatMessage({
        defaultMessage:
          "Go to the Styles page and choose a writing style to change how your dictation sounds.",
      }),
      done: hasSelectedWritingStyle,
    },
    {
      label: intl.formatMessage({
        defaultMessage: "Add a word to your dictionary",
      }),
      info: intl.formatMessage({
        defaultMessage:
          "Open the Dictionary page and add a glossary term or replacement rule.",
      }),
      done: hasAddedDictionaryWord,
    },
  ];

  const completedCount = checklist.filter((i) => i.done).length;
  const progress = (completedCount / checklist.length) * 100;
  const allDone = completedCount === checklist.length;

  const onboardedBeforeCutoff = useMemo(
    () => onboardedAt && dayjs(onboardedAt).isBefore("2026-02-12"),
    [onboardedAt],
  );

  if (
    !supportsAppDetection ||
    isDismissed ||
    allDone ||
    onboardedBeforeCutoff
  ) {
    return null;
  }

  return (
    <Box>
      <Stack
        direction="row"
        sx={{
          justifyContent: "space-between",
          alignItems: "center",
          mb: 1,
        }}
      >
        <Stack
          direction="row"
          spacing={1}
          sx={{
            alignItems: "baseline",
          }}
        >
          <Typography
            id={progressNameId}
            component="h2"
            variant="h6"
            sx={{
              fontWeight: 600,
            }}
          >
            <FormattedMessage defaultMessage="Getting started" />
          </Typography>
          <Typography
            variant="caption"
            component="button"
            type="button"
            onClick={() => setDismissed(true)}
            sx={{
              color: "text.secondary",
              cursor: "pointer",
              background: "none",
              border: 0,
              p: 0,
              borderRadius: 0.5,
              "&:hover": { textDecoration: "underline" },
              "&:focus-visible": {
                outline: `${FOCUS_OUTLINE_WIDTH} solid`,
                outlineColor: "primary.main",
                outlineOffset: 2,
              },
            }}
          >
            <FormattedMessage defaultMessage="Skip" />
          </Typography>
        </Stack>
        <Typography
          id={progressValueId}
          variant="body2"
          sx={{
            color: "text.secondary",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <FormattedMessage
            defaultMessage="{completed} of {total}"
            values={{ completed: completedCount, total: checklist.length }}
          />
        </Typography>
      </Stack>
      <LinearProgress
        aria-labelledby={`${progressNameId} ${progressValueId}`}
        variant="determinate"
        value={progress}
        sx={{
          ...progressBarSx,
          bgcolor: "var(--app-palette-level2)",
          mb: 1,
          "& .MuiLinearProgress-bar": {
            bgcolor: "var(--app-palette-chrome)",
            borderRadius: progressBarSx.borderRadius,
          },
        }}
      />
      <Stack spacing={0}>
        {checklist.map((item) => (
          <ChecklistRow key={item.label} item={item} />
        ))}
      </Stack>
    </Box>
  );
}

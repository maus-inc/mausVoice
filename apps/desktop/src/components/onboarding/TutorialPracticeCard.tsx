import { RADIUS_CONTROL, RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import {
  Check,
  Mail,
  MessageSquare,
  Mic,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import type { RefObject } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import type { OnboardingDictationOutcome } from "../../state/onboarding.state";
import { cssTransition, duration, easeOutQuint } from "../../styles/motion";
import {
  highlight,
  ink,
  onDark,
  surfaceAlpha,
  surfaces,
} from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { getOnboardingStageCardSx } from "./onboarding-styles";
import type { TutorialReadiness } from "./tutorial-readiness";

export type PracticeTemplate = "message" | "email";
const PRACTICE_TEMPLATES: readonly PracticeTemplate[] = ["message", "email"];

const CapturePillWaveform = ({ isListening }: { isListening: boolean }) => (
  <Stack
    direction="row"
    spacing="2px"
    aria-hidden="true"
    sx={{ alignItems: "center", height: 12, ml: 0.25 }}
  >
    {[0.35, 0.75, 1, 0.6, 0.35].map((r, i) => (
      <Box
        key={i}
        sx={{
          width: 2,
          height: Math.max(3, Math.round(r * 11)),
          borderRadius: RADIUS_PILL,
          bgcolor: isListening ? "error.main" : onDark(0.45),
        }}
      />
    ))}
  </Stack>
);

const resolveCapturePillContent = ({
  isListening,
  isTranscribing,
  dictationVerified,
  readiness,
}: {
  isListening: boolean;
  isTranscribing: boolean;
  dictationVerified: boolean;
  readiness: TutorialReadiness;
}): { leading: React.ReactNode; label: React.ReactNode } => {
  if (isListening) {
    return {
      leading: (
        <Box
          component="span"
          aria-hidden="true"
          sx={{
            width: 7,
            height: 7,
            borderRadius: RADIUS_PILL,
            bgcolor: "error.main",
            flexShrink: 0,
          }}
        />
      ),
      label: <FormattedMessage defaultMessage="Listening" />,
    };
  }
  if (isTranscribing) {
    return {
      leading: (
        <Skeleton
          variant="circular"
          width={11}
          height={11}
          aria-hidden="true"
          sx={{ bgcolor: onDark(0.35) }}
        />
      ),
      label: <FormattedMessage defaultMessage="Transcribing" />,
    };
  }
  if (dictationVerified) {
    return {
      leading: (
        <Box
          component="span"
          aria-hidden="true"
          sx={{
            color: "success.main",
            display: "inline-flex",
            alignItems: "center",
          }}
        >
          <Check size={13} strokeWidth={1.9} />
        </Box>
      ),
      label: <FormattedMessage defaultMessage="Dictation confirmed" />,
    };
  }
  if (readiness === "checking") {
    return {
      leading: (
        <Skeleton
          variant="circular"
          width={11}
          height={11}
          aria-hidden="true"
          sx={{ bgcolor: onDark(0.3) }}
        />
      ),
      label: <FormattedMessage defaultMessage="Checking setup..." />,
    };
  }
  if (readiness !== "ready") {
    return {
      leading: (
        <Box
          component="span"
          aria-hidden="true"
          sx={{ color: "warning.main", display: "inline-flex" }}
        >
          <TriangleAlert size={12} strokeWidth={1.9} />
        </Box>
      ),
      label:
        readiness === "unavailable" ? (
          <FormattedMessage defaultMessage="Unavailable" />
        ) : (
          <FormattedMessage defaultMessage="Setup needed" />
        ),
    };
  }
  return {
    leading: (
      <Box
        component="span"
        aria-hidden="true"
        sx={{ color: onDark(0.7), display: "inline-flex" }}
      >
        <Mic size={12} strokeWidth={1.9} />
      </Box>
    ),
    label: <FormattedMessage defaultMessage="Hold shortcut to dictate" />,
  };
};

const FloatingCapturePill = ({
  isListening,
  isTranscribing,
  dictationVerified,
  readiness,
}: {
  isListening: boolean;
  isTranscribing: boolean;
  dictationVerified: boolean;
  readiness: TutorialReadiness;
}) => {
  const isDark = useIsDarkMode();
  const pillBg = surfaceAlpha(surfaces.dark.level1, 0.94);
  const { leading, label } = resolveCapturePillContent({
    isListening,
    isTranscribing,
    dictationVerified,
    readiness,
  });
  const showWave = (readiness === "ready" || isListening) && !dictationVerified;

  return (
    <Stack
      direction="row"
      spacing={1.1}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      sx={{
        alignItems: "center",
        alignSelf: "center",
        px: 2,
        py: 0.85,
        borderRadius: RADIUS_PILL,
        bgcolor: pillBg,
        color: onDark(0.92),
        border: `1px solid ${highlight(0.14)}`,
        boxShadow: isDark
          ? `inset 0 1px 0 ${highlight(0.1)}, 0 14px 32px -12px ${ink(0.75)}`
          : `inset 0 1px 0 ${highlight(0.16)}, 0 2px 6px ${ink(0.12)}, 0 14px 30px -12px ${ink(0.28)}`,
      }}
    >
      {leading}
      <Typography
        variant="caption"
        sx={{
          fontWeight: 540,
          color: onDark(0.92),
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </Typography>
      {showWave && <CapturePillWaveform isListening={isListening} />}
    </Stack>
  );
};

const OUTCOME_BADGE_MAP: Record<
  "failed" | "empty" | "cancelled",
  { color: string; weight: number; label: React.ReactNode }
> = {
  failed: {
    color: "error.main",
    weight: 560,
    label: <FormattedMessage defaultMessage="Dictation failed" />,
  },
  empty: {
    color: "warning.main",
    weight: 560,
    label: <FormattedMessage defaultMessage="No speech detected" />,
  },
  cancelled: {
    color: "text.secondary",
    weight: 400,
    label: <FormattedMessage defaultMessage="Cancelled" />,
  },
};

const READINESS_BADGE_MAP: Record<
  TutorialReadiness,
  { color: string; weight: number; label: React.ReactNode }
> = {
  checking: {
    color: "text.secondary",
    weight: 400,
    label: <FormattedMessage defaultMessage="Checking readiness" />,
  },
  unavailable: {
    color: "error.main",
    weight: 560,
    label: <FormattedMessage defaultMessage="Unavailable" />,
  },
  "not-configured": {
    color: "warning.main",
    weight: 560,
    label: <FormattedMessage defaultMessage="Not configured" />,
  },
  ready: {
    color: "success.main",
    weight: 540,
    label: <FormattedMessage defaultMessage="Ready to test" />,
  },
};

const resolveStatusBadgeSpec = (
  readiness: TutorialReadiness,
  lastOutcome: OnboardingDictationOutcome | null,
) => {
  if (lastOutcome && lastOutcome.status !== "completed") {
    return OUTCOME_BADGE_MAP[lastOutcome.status];
  }
  return readiness === "ready" ? READINESS_BADGE_MAP.ready : null;
};

const PracticeStatusBadge = ({
  readiness,
  dictationVerified,
  verifiedWordCount,
  isListening,
  isTranscribing,
  lastOutcome,
}: {
  readiness: TutorialReadiness;
  dictationVerified: boolean;
  verifiedWordCount: number;
  isListening: boolean;
  isTranscribing: boolean;
  lastOutcome: OnboardingDictationOutcome | null;
}) => {
  if (isListening || isTranscribing) {
    return (
      <Typography
        variant="caption"
        sx={{
          color: isListening ? "text.primary" : "text.secondary",
          fontWeight: isListening ? 560 : 400,
        }}
      >
        {isListening ? (
          <FormattedMessage defaultMessage="Listening" />
        ) : (
          <FormattedMessage defaultMessage="Transcribing" />
        )}
      </Typography>
    );
  }
  if (dictationVerified) {
    return (
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: "center", color: "success.main" }}
      >
        <Check size={13} strokeWidth={1.9} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 560 }}>
          <FormattedMessage
            defaultMessage="Verified ({count, plural, one {# word} other {# words}})"
            values={{ count: verifiedWordCount }}
          />
        </Typography>
      </Stack>
    );
  }
  const spec = resolveStatusBadgeSpec(readiness, lastOutcome);
  if (!spec) return null;
  return (
    <Typography
      variant="caption"
      sx={{ color: spec.color, fontWeight: spec.weight }}
    >
      {spec.label}
    </Typography>
  );
};

const getTemplateTabStyle = (active: boolean, isDark: boolean) => {
  if (!active) {
    return {
      fontWeight: 480,
      bgcolor: "transparent",
      color: "text.secondary",
      boxShadow: "none",
    };
  }
  return {
    fontWeight: 580,
    bgcolor: isDark ? highlight(0.14) : highlight(0.98),
    color: "text.primary",
    boxShadow: isDark ? `0 1px 2px ${ink(0.45)}` : `0 1px 3px ${ink(0.1)}`,
  };
};

const TemplateTabButton = ({
  templateKey,
  index,
  active,
  isDark,
  tabRefs,
  onSelect,
  onKeyDown,
}: {
  templateKey: PracticeTemplate;
  index: number;
  active: boolean;
  isDark: boolean;
  tabRefs: RefObject<Array<HTMLButtonElement | null>>;
  onSelect: (next: PracticeTemplate) => void;
  onKeyDown: (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => void;
}) => {
  const Icon = templateKey === "message" ? MessageSquare : Mail;
  const visual = getTemplateTabStyle(active, isDark);

  return (
    <Box
      component="button"
      ref={(el: HTMLButtonElement | null) => {
        tabRefs.current[index] = el;
      }}
      id={`tutorial-tab-${templateKey}`}
      type="button"
      role="tab"
      aria-selected={active}
      aria-controls="tutorial-practice-panel"
      tabIndex={active ? 0 : -1}
      onClick={() => onSelect(templateKey)}
      onKeyDown={(event) => onKeyDown(event, index)}
      sx={{
        display: "inline-flex",
        alignItems: "center",
        minHeight: 26,
        gap: 0.65,
        px: 1.4,
        py: 0.45,
        border: 0,
        borderRadius: RADIUS_CONTROL,
        font: "inherit",
        typography: "labelSmall",
        whiteSpace: "nowrap",
        cursor: "pointer",
        transition: cssTransition(
          "background-color",
          duration.fast,
          easeOutQuint,
        ),
        ...visual,
      }}
    >
      <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
      {templateKey === "message" ? (
        <FormattedMessage defaultMessage="Message" />
      ) : (
        <FormattedMessage defaultMessage="Email" />
      )}
    </Box>
  );
};

const RetryAlertAction = ({
  onRetry,
  withIcon = true,
}: {
  onRetry: () => void;
  withIcon?: boolean;
}) => (
  <Button
    color="inherit"
    size="small"
    startIcon={withIcon ? <RefreshCw size={13} strokeWidth={1.9} /> : undefined}
    onClick={onRetry}
    sx={{ whiteSpace: "nowrap", flexShrink: 0 }}
  >
    <FormattedMessage defaultMessage="Try again" />
  </Button>
);

const PracticeOutcomeAlert = ({
  lastOutcome,
  onRetryPractice,
}: {
  lastOutcome: OnboardingDictationOutcome | null;
  onRetryPractice: () => void;
}) => {
  if (!lastOutcome || lastOutcome.status === "completed") return null;
  if (lastOutcome.status === "empty") {
    return (
      <Alert
        severity="warning"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
        action={<RetryAlertAction onRetry={onRetryPractice} />}
      >
        <FormattedMessage defaultMessage="Nothing was transcribed from that recording. Speak closer to the microphone and try again." />
      </Alert>
    );
  }
  if (lastOutcome.status === "cancelled") {
    return (
      <Alert
        severity="info"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
        action={<RetryAlertAction onRetry={onRetryPractice} withIcon={false} />}
      >
        <FormattedMessage defaultMessage="Dictation was cancelled. Hold your shortcut when you are ready to try again." />
      </Alert>
    );
  }
  return (
    <Alert
      severity="error"
      sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
      action={<RetryAlertAction onRetry={onRetryPractice} />}
    >
      {lastOutcome.error ? (
        <FormattedMessage
          defaultMessage="Dictation failed: {error}"
          values={{ error: lastOutcome.error }}
        />
      ) : (
        <FormattedMessage defaultMessage="Dictation failed. Check your model or API key and try again." />
      )}
    </Alert>
  );
};

const PracticeOutcomeFeedback = ({
  typedWithoutDictation,
  dictationVerified,
  lastOutcome,
  onRetryPractice,
}: {
  typedWithoutDictation: boolean;
  dictationVerified: boolean;
  lastOutcome: OnboardingDictationOutcome | null;
  onRetryPractice: () => void;
}) => (
  <>
    {typedWithoutDictation && !dictationVerified && (
      <Alert
        severity="info"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
      >
        <FormattedMessage defaultMessage="Typed text does not verify dictation. Hold your shortcut and speak to complete this test." />
      </Alert>
    )}
    <PracticeOutcomeAlert
      lastOutcome={lastOutcome}
      onRetryPractice={onRetryPractice}
    />
    {dictationVerified && (
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", justifyContent: "space-between" }}
      >
        <Stack
          direction="row"
          spacing={0.65}
          sx={{ alignItems: "center", color: "success.main" }}
        >
          <Check size={15} strokeWidth={1.9} aria-hidden="true" />
          <Typography variant="caption" sx={{ fontWeight: 560 }}>
            <FormattedMessage defaultMessage="Real dictation confirmed" />
          </Typography>
        </Stack>
        <Button size="small" variant="text" onClick={onRetryPractice}>
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      </Stack>
    )}
  </>
);

const PracticeSheetHeader = ({
  template,
  isDark,
  tabRefs,
  onTemplateChange,
  onTemplateKeyDown,
}: {
  template: PracticeTemplate;
  isDark: boolean;
  tabRefs: RefObject<Array<HTMLButtonElement | null>>;
  onTemplateChange: (next: PracticeTemplate) => void;
  onTemplateKeyDown: (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => void;
}) => {
  const intl = useIntl();
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: "1fr auto 1fr",
        alignItems: "center",
        gap: 1,
        px: 2,
        py: 1,
        bgcolor: isDark ? highlight(0.025) : ink(0.025),
        borderBottom: isDark ? hairline.dark(0.07) : hairline.light(0.07),
      }}
    >
      <Stack direction="row" spacing={0.7} aria-hidden="true">
        {[0, 1, 2].map((dot) => (
          <Box
            key={dot}
            sx={{
              width: 8,
              height: 8,
              borderRadius: RADIUS_PILL,
              bgcolor: isDark ? highlight(0.18) : ink(0.16),
            }}
          />
        ))}
      </Stack>
      <Box
        role="tablist"
        aria-label={intl.formatMessage({ defaultMessage: "Practice format" })}
        sx={{
          display: "inline-flex",
          gap: 0.25,
          p: 0.35,
          borderRadius: RADIUS_INPUT,
          bgcolor: isDark ? highlight(0.065) : ink(0.055),
        }}
      >
        {PRACTICE_TEMPLATES.map((key, index) => (
          <TemplateTabButton
            key={key}
            templateKey={key}
            index={index}
            active={template === key}
            isDark={isDark}
            tabRefs={tabRefs}
            onSelect={onTemplateChange}
            onKeyDown={onTemplateKeyDown}
          />
        ))}
      </Box>
      <Box aria-hidden="true" />
    </Box>
  );
};

const EmailComposeMeta = ({ isDark }: { isDark: boolean }) => (
  <Stack
    spacing={0.5}
    sx={{
      mb: 1.5,
      pb: 1.25,
      borderBottom: isDark ? hairline.dark(0.06) : hairline.light(0.06),
    }}
  >
    <Typography variant="caption" sx={{ color: "text.secondary" }}>
      <FormattedMessage defaultMessage="To: Team" />
    </Typography>
    <Typography variant="caption" sx={{ color: "text.secondary" }}>
      <FormattedMessage defaultMessage="Subject: Quick update" />
    </Typography>
  </Stack>
);

const getSheetChrome = (isDark: boolean) => getOnboardingStageCardSx(isDark);

const PracticeComposeEditor = ({
  isMessage,
  isDark,
  inputRef,
  practiceText,
  onPracticeChange,
  userName,
}: {
  isMessage: boolean;
  isDark: boolean;
  inputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  practiceText: string;
  onPracticeChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  userName: string;
}) => {
  const intl = useIntl();
  const fieldLabel = isMessage
    ? intl.formatMessage({ defaultMessage: "Practice message" })
    : intl.formatMessage({ defaultMessage: "Practice email" });
  const name = userName || intl.formatMessage({ defaultMessage: "me" });

  return (
    <Box sx={{ p: 2.25, pb: 2.5 }}>
      {!isMessage && <EmailComposeMeta isDark={isDark} />}
      <TextField
        inputRef={inputRef}
        multiline
        minRows={4}
        maxRows={7}
        fullWidth
        variant="standard"
        value={practiceText}
        onChange={onPracticeChange}
        label={fieldLabel}
        placeholder={intl.formatMessage(
          {
            defaultMessage:
              'Click here, hold your shortcut, and say: "Hi, this is {name} testing mausVoice."',
          },
          { name },
        )}
        sx={{
          "& .MuiInputBase-input, & .MuiInputLabel-root": {
            fontFamily: "var(--font-ui)",
          },
          "& .MuiInputBase-input": {
            typography: "body2",
            lineHeight: 1.6,
            mt: 0.5,
            overflowY: "auto",
            "@supports not selector(::-webkit-scrollbar)": {
              scrollbarWidth: "thin",
            },
            "&::-webkit-scrollbar": { width: 6 },
            "&::-webkit-scrollbar-track": { background: "transparent" },
            "&::-webkit-scrollbar-thumb": {
              borderRadius: 999,
              bgcolor: isDark ? highlight(0.14) : ink(0.14),
            },
          },
          "& .MuiInputBase-input::placeholder": {
            fontFamily: "var(--font-ui)",
            fontStyle: "normal",
            opacity: isDark ? 0.56 : 0.54,
          },
        }}
        slotProps={{
          input: { disableUnderline: true },
          inputLabel: { shrink: true },
        }}
      />
    </Box>
  );
};

export const TutorialPracticeCard = (props: {
  template: PracticeTemplate;
  onTemplateChange: (next: PracticeTemplate) => void;
  onTemplateKeyDown: (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => void;
  tabRefs: RefObject<Array<HTMLButtonElement | null>>;
  inputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  practiceText: string;
  onPracticeChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  userName: string;
  readiness: TutorialReadiness;
  dictationVerified: boolean;
  verifiedWordCount: number;
  isListening: boolean;
  isTranscribing: boolean;
  lastOutcome: OnboardingDictationOutcome | null;
  typedWithoutDictation: boolean;
  onRetryPractice: () => void;
}) => {
  const isDark = useIsDarkMode();
  const isMessage = props.template === "message";

  return (
    <Stack spacing={2} sx={{ width: "100%", maxWidth: 440 }}>
      <Box
        id="tutorial-practice-panel"
        role="tabpanel"
        aria-labelledby={`tutorial-tab-${props.template}`}
        sx={{
          overflow: "hidden",
          ...getSheetChrome(isDark),
        }}
      >
        <PracticeSheetHeader
          template={props.template}
          isDark={isDark}
          tabRefs={props.tabRefs}
          onTemplateChange={props.onTemplateChange}
          onTemplateKeyDown={props.onTemplateKeyDown}
        />
        <Box
          sx={{
            px: 2.25,
            pt: 1.5,
            display: "flex",
            justifyContent: "flex-end",
            "&:empty": { display: "none" },
          }}
        >
          <PracticeStatusBadge
            readiness={props.readiness}
            dictationVerified={props.dictationVerified}
            verifiedWordCount={props.verifiedWordCount}
            isListening={props.isListening}
            isTranscribing={props.isTranscribing}
            lastOutcome={props.lastOutcome}
          />
        </Box>
        <PracticeComposeEditor
          isMessage={isMessage}
          isDark={isDark}
          inputRef={props.inputRef}
          practiceText={props.practiceText}
          onPracticeChange={props.onPracticeChange}
          userName={props.userName}
        />
      </Box>
      <FloatingCapturePill
        isListening={props.isListening}
        isTranscribing={props.isTranscribing}
        dictationVerified={props.dictationVerified}
        readiness={props.readiness}
      />
      <PracticeOutcomeFeedback
        typedWithoutDictation={props.typedWithoutDictation}
        dictationVerified={props.dictationVerified}
        lastOutcome={props.lastOutcome}
        onRetryPractice={props.onRetryPractice}
      />
    </Stack>
  );
};

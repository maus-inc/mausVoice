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
  useMediaQuery,
} from "@mui/material";
import { AnimatePresence, motion } from "framer-motion";
import { useId, type RefObject } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import type { OnboardingDictationOutcome } from "../../state/onboarding.state";
import {
  cssTransition,
  duration,
  easeOutQuint,
  reducedMotionQuery,
  springSnappy,
} from "../../styles/motion";
import {
  highlight,
  ink,
  onDark,
  surfaceAlpha,
  surfaces,
} from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { AnimatedStatusSwap } from "./AnimatedStatusSwap";
import { HotkeyBadge } from "../common/HotkeyBadge";
import {
  getOnboardingStageCardSx,
  getOnboardingStatusColors,
} from "./onboarding-styles";
import type { TutorialReadiness } from "./tutorial-readiness";

export type PracticeTemplate = "message" | "email";
const PRACTICE_TEMPLATES: readonly PracticeTemplate[] = ["message", "email"];

const CapturePillWaveform = ({
  isListening,
  reducedMotion,
}: {
  isListening: boolean;
  reducedMotion: boolean;
}) => (
  <Stack
    direction="row"
    spacing="2px"
    aria-hidden="true"
    sx={{ alignItems: "center", height: 12, ml: 0.25 }}
  >
    {[0.4, 0.78, 1, 0.64, 0.4].map((r, i) => (
      <Box
        key={i}
        sx={{
          width: 2,
          height: 11,
          borderRadius: RADIUS_PILL,
          bgcolor: isListening ? "error.main" : onDark(0.55),
          transformOrigin: "center",
          transform: `scaleY(${r})`,
          "@keyframes pillWave": {
            "0%, 100%": { transform: `scaleY(${Math.max(0.28, r * 0.45)})` },
            "50%": { transform: `scaleY(${r})` },
          },
          animation: reducedMotion
            ? "none"
            : `pillWave ${isListening ? 0.72 + i * 0.08 : 1.55 + i * 0.14}s ${i * 0.1}s ease-in-out infinite`,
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

const PillShortcutBadge = ({ dictateCombo }: { dictateCombo?: string[] }) => {
  if (!dictateCombo || dictateCombo.length === 0) return null;
  return (
    <HotkeyBadge
      keys={dictateCombo}
      appearance="classic"
      sx={{
        "& span": {
          bgcolor: highlight(0.14),
          color: onDark(0.9),
          boxShadow: `inset 0 1px 0 ${highlight(0.2)}, inset 0 -1.5px 0 ${ink(0.4)}`,
          minWidth: 19,
          minHeight: 19,
          fontSize: "0.6875rem",
          px: 0.55,
          py: 0.15,
        },
      }}
    />
  );
};

const resolvePillStateKey = (
  isListening: boolean,
  isTranscribing: boolean,
  dictationVerified: boolean,
  readiness: TutorialReadiness,
): string => {
  if (isListening) return "listening";
  if (isTranscribing) return "transcribing";
  if (dictationVerified) return "verified";
  return readiness;
};

const FloatingCapturePill = ({
  isListening,
  isTranscribing,
  dictationVerified,
  readiness,
  dictateCombo,
}: {
  isListening: boolean;
  isTranscribing: boolean;
  dictationVerified: boolean;
  readiness: TutorialReadiness;
  dictateCombo?: string[];
}) => {
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const { leading, label } = resolveCapturePillContent({
    isListening,
    isTranscribing,
    dictationVerified,
    readiness,
  });
  const showWave = (readiness === "ready" || isListening) && !dictationVerified;
  const pillStateKey = resolvePillStateKey(
    isListening,
    isTranscribing,
    dictationVerified,
    readiness,
  );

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
        bgcolor: surfaceAlpha(surfaces.dark.level1, 0.94),
        color: onDark(0.92),
        border: `1px solid ${highlight(0.14)}`,
        boxShadow: isDark
          ? `inset 0 1px 0 ${highlight(0.1)}, 0 14px 32px -12px ${ink(0.75)}`
          : `inset 0 1px 0 ${highlight(0.16)}, 0 2px 6px ${ink(0.12)}, 0 14px 30px -12px ${ink(0.28)}`,
      }}
    >
      <AnimatedStatusSwap
        swapKey={pillStateKey}
        reducedMotion={reducedMotion}
        yOffset={3}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          {leading}
          <Typography
            variant="caption"
            sx={{ fontWeight: 540, color: onDark(0.92), whiteSpace: "nowrap" }}
          >
            {label}
          </Typography>
        </Stack>
      </AnimatedStatusSwap>
      {readiness === "ready" &&
        !isListening &&
        !isTranscribing &&
        !dictationVerified && <PillShortcutBadge dictateCombo={dictateCombo} />}
      {showWave && (
        <CapturePillWaveform
          isListening={isListening}
          reducedMotion={reducedMotion}
        />
      )}
    </Stack>
  );
};

const getOutcomeBadgeMap = (
  isDark: boolean,
): Record<
  "failed" | "empty" | "cancelled",
  { color: string; weight: number; label: React.ReactNode }
> => {
  const tone = getOnboardingStatusColors(isDark);
  return {
    failed: {
      color: "error.main",
      weight: 560,
      label: <FormattedMessage defaultMessage="Dictation failed" />,
    },
    empty: {
      color: tone.warningText,
      weight: 560,
      label: <FormattedMessage defaultMessage="No speech detected" />,
    },
    cancelled: {
      color: "text.secondary",
      weight: 400,
      label: <FormattedMessage defaultMessage="Cancelled" />,
    },
  };
};

const getReadinessBadgeMap = (
  isDark: boolean,
): Record<
  TutorialReadiness,
  { color: string; weight: number; label: React.ReactNode }
> => {
  const tone = getOnboardingStatusColors(isDark);
  return {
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
      color: tone.warningText,
      weight: 560,
      label: <FormattedMessage defaultMessage="Not configured" />,
    },
    ready: {
      color: tone.success,
      weight: 540,
      label: <FormattedMessage defaultMessage="Ready to test" />,
    },
  };
};

const resolveStatusBadgeSpec = (
  readiness: TutorialReadiness,
  lastOutcome: OnboardingDictationOutcome | null,
  isDark: boolean,
) => {
  if (lastOutcome && lastOutcome.status !== "completed") {
    return getOutcomeBadgeMap(isDark)[lastOutcome.status];
  }
  return readiness === "ready" ? getReadinessBadgeMap(isDark).ready : null;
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
  const isDark = useIsDarkMode();
  const statusColors = getOnboardingStatusColors(isDark);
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
        sx={{ alignItems: "center", color: statusColors.success }}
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
  const spec = resolveStatusBadgeSpec(readiness, lastOutcome, isDark);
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
  thumbId,
  reducedMotion,
  tabRefs,
  onSelect,
  onKeyDown,
}: {
  templateKey: PracticeTemplate;
  index: number;
  active: boolean;
  isDark: boolean;
  thumbId: string;
  reducedMotion: boolean;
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
        position: "relative",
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
        fontWeight: visual.fontWeight,
        color: visual.color,
        bgcolor: "transparent",
        whiteSpace: "nowrap",
        userSelect: "none",
        cursor: "pointer",
        transition: cssTransition("color", duration.fast, easeOutQuint),
      }}
    >
      {active && (
        <Box
          component={motion.span}
          layoutId={thumbId}
          transition={reducedMotion ? { duration: 0 } : springSnappy}
          aria-hidden="true"
          sx={{
            position: "absolute",
            inset: 0,
            borderRadius: RADIUS_CONTROL,
            bgcolor: visual.bgcolor,
            boxShadow: visual.boxShadow,
            zIndex: 0,
            "@media (forced-colors: active)": {
              border: "2px solid Highlight",
            },
          }}
        />
      )}
      <Box
        component="span"
        sx={{
          position: "relative",
          zIndex: 1,
          display: "inline-flex",
          alignItems: "center",
          gap: 0.65,
        }}
      >
        <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
        {templateKey === "message" ? (
          <FormattedMessage defaultMessage="Message" />
        ) : (
          <FormattedMessage defaultMessage="Email" />
        )}
      </Box>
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
}) => {
  const statusColors = getOnboardingStatusColors(useIsDarkMode());
  return (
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
            sx={{ alignItems: "center", color: statusColors.success }}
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
};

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
  const thumbId = useId();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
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
          "@media (forced-colors: active)": {
            border: "1px solid CanvasText",
          },
        }}
      >
        {PRACTICE_TEMPLATES.map((key, index) => (
          <TemplateTabButton
            key={key}
            templateKey={key}
            index={index}
            active={template === key}
            isDark={isDark}
            thumbId={`${thumbId}-template-thumb`}
            reducedMotion={reducedMotion}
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
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const fieldLabel = isMessage
    ? intl.formatMessage({ defaultMessage: "Practice message" })
    : intl.formatMessage({ defaultMessage: "Practice email" });
  const name = userName || intl.formatMessage({ defaultMessage: "me" });

  return (
    <Box sx={{ p: 2.25, pb: 2.5 }}>
      <AnimatePresence initial={false}>
        {!isMessage && (
          <motion.div
            key="email-meta"
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{
              duration: reducedMotion ? 0.08 : duration.fast,
              ease: easeOutQuint,
            }}
          >
            <EmailComposeMeta isDark={isDark} />
          </motion.div>
        )}
      </AnimatePresence>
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
  dictateCombo?: string[];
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
        dictateCombo={props.dictateCombo}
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

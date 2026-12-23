import { RADIUS_INPUT } from "../../styles/radii";
import { TriangleAlert } from "lucide-react";
import { Alert, Box, Button, Skeleton, Stack, Typography } from "@mui/material";
import { countWords } from "@maus-inc/utilities";
import { useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { loadApiKeys } from "../../actions/api-key.actions";
import {
  clearOnboardingDictationOutcome,
  goToOnboardingPage,
} from "../../actions/onboarding.actions";
import { refreshLocalTranscriptionModelStatuses } from "../../actions/settings-local-transcription.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { highlight, ink } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { produceAppState, useAppStore } from "../../store";
import { trackButtonClick } from "../../utils/analytics.utils";
import {
  DICTATE_HOTKEY,
  getHotkeyCombosForAction,
} from "../../utils/keyboard.utils";
import { getEffectiveTranscriptionMode } from "../../utils/user.utils";
import { HotkeyBadge } from "../common/HotkeyBadge";
import {
  getOnboardingStageSecondaryButtonSx,
  getOnboardingStatusColors,
} from "./onboarding-styles";
import {
  BackButton,
  DualPaneLayout,
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";
import {
  type PracticeTemplate,
  TutorialPracticeCard,
} from "./TutorialPracticeCard";
import { getTutorialReadiness } from "./tutorial-readiness";
import { useTutorialLifecycle } from "./useTutorialLifecycle";

const EMPTY_COMBO: string[] = [];
const PRACTICE_TEMPLATES: readonly PracticeTemplate[] = ["message", "email"];

const NotConfiguredNotice = ({
  effectiveMode,
  isDark,
  onFixEngine,
}: {
  effectiveMode: "local" | "api";
  isDark: boolean;
  onFixEngine: () => void;
}) => (
  <Stack
    direction="row"
    spacing={1.75}
    sx={{
      alignItems: "center",
      justifyContent: "space-between",
      px: 2,
      py: 1.4,
      borderRadius: RADIUS_INPUT,
      border: isDark ? hairline.dark(0.095) : hairline.light(0.085),
      bgcolor: isDark ? highlight(0.03) : "background.paper",
      boxShadow: isDark
        ? `inset 0 1px 0 ${highlight(0.05)}`
        : `inset 0 1px 0 ${highlight(0.9)}, 0 1px 2px ${ink(0.035)}`,
    }}
  >
    <Box
      aria-hidden="true"
      sx={{
        color: getOnboardingStatusColors(isDark).warningIcon,
        display: "flex",
        flexShrink: 0,
        alignSelf: "flex-start",
        mt: "2px",
      }}
    >
      <TriangleAlert size={15} strokeWidth={1.9} />
    </Box>
    <Typography
      variant="caption"
      sx={{
        color: "text.secondary",
        lineHeight: 1.45,
        flex: 1,
        minWidth: 0,
      }}
    >
      {effectiveMode === "local" ? (
        <FormattedMessage defaultMessage="No local model is downloaded yet. Download a model before testing dictation, or skip the tutorial for now." />
      ) : (
        <FormattedMessage defaultMessage="No transcription API key is connected yet. Connect a key before testing dictation, or skip the tutorial for now." />
      )}
    </Typography>
    <Button
      size="small"
      variant="outlined"
      onClick={onFixEngine}
      sx={{
        ...getOnboardingStageSecondaryButtonSx(isDark),
        flexShrink: 0,
      }}
    >
      {effectiveMode === "local" ? (
        <FormattedMessage defaultMessage="Choose model" />
      ) : (
        <FormattedMessage defaultMessage="Add key" />
      )}
    </Button>
  </Stack>
);

const ReadinessNotice = ({
  readiness,
  effectiveMode,
  modelStatusesError,
  onFixEngine,
  onRetryReadiness,
}: {
  readiness: ReturnType<typeof getTutorialReadiness>;
  effectiveMode: "local" | "api";
  modelStatusesError: string | null;
  onFixEngine: () => void;
  onRetryReadiness: () => void;
}) => {
  const isDark = useIsDarkMode();
  if (readiness === "checking") {
    return (
      <Stack
        direction="row"
        spacing={1}
        role="status"
        aria-busy="true"
        sx={{ alignItems: "center", color: "text.secondary" }}
      >
        <Skeleton
          variant="circular"
          width={13}
          height={13}
          aria-hidden="true"
        />
        <Typography variant="caption">
          {effectiveMode === "local" ? (
            <FormattedMessage defaultMessage="Checking local transcription model..." />
          ) : (
            <FormattedMessage defaultMessage="Checking connected API keys..." />
          )}
        </Typography>
      </Stack>
    );
  }

  if (readiness === "unavailable") {
    return (
      <Alert
        severity="error"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
        action={
          <Button color="inherit" size="small" onClick={onRetryReadiness}>
            <FormattedMessage defaultMessage="Retry" />
          </Button>
        }
      >
        {effectiveMode === "local" ? (
          (modelStatusesError ?? (
            <FormattedMessage defaultMessage="Could not verify your local transcription model right now." />
          ))
        ) : (
          <FormattedMessage defaultMessage="Could not load your API keys right now. Retry or skip this step." />
        )}
      </Alert>
    );
  }

  if (readiness === "not-configured") {
    return (
      <NotConfiguredNotice
        effectiveMode={effectiveMode}
        isDark={isDark}
        onFixEngine={onFixEngine}
      />
    );
  }

  return null;
};

const TutorialInstructionsPane = ({
  actions,
  dictateCombo,
  readiness,
  effectiveMode,
  modelStatusesError,
  submitError,
  retryingSubmit,
  finishing,
  finishError,
  dictationVerified,
  onRetryReadiness,
  onRetrySubmit,
}: {
  actions: React.ReactNode;
  dictateCombo: string[];
  readiness: ReturnType<typeof getTutorialReadiness>;
  effectiveMode: "local" | "api";
  modelStatusesError: string | null;
  submitError: string | null;
  retryingSubmit: boolean;
  finishing: boolean;
  finishError: string | null;
  dictationVerified: boolean;
  onRetryReadiness: () => void;
  onRetrySubmit: () => void;
}) => {
  const statusColors = getOnboardingStatusColors(useIsDarkMode());
  return (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={actions}
      hideActionsBelowMd
    >
      <Stack spacing={2.5}>
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Try your first dictation" />}
          subtitle={
            <FormattedMessage
              defaultMessage="Click in the practice field, hold {shortcut}, say a short sentence, then release."
              values={{
                shortcut: (
                  <Box
                    component="span"
                    key="shortcut"
                    sx={{ whiteSpace: "nowrap" }}
                  >
                    <HotkeyBadge
                      keys={dictateCombo}
                      appearance="classic"
                      sx={{
                        verticalAlign: "middle",
                        ml: 0.1,
                        mr: -0.5,
                        mt: "-2px",
                      }}
                    />
                    {"\u2060"}
                  </Box>
                ),
              }}
            />
          }
        />

        <ReadinessNotice
          readiness={readiness}
          effectiveMode={effectiveMode}
          modelStatusesError={modelStatusesError}
          onFixEngine={() => {
            trackButtonClick("onboarding_tutorial_fix_engine");
            goToOnboardingPage("chooseTranscription");
          }}
          onRetryReadiness={onRetryReadiness}
        />

        {submitError && (
          <Alert
            severity="warning"
            sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
            action={
              <Button
                color="inherit"
                size="small"
                disabled={retryingSubmit || finishing}
                onClick={onRetrySubmit}
              >
                <FormattedMessage defaultMessage="Retry" />
              </Button>
            }
          >
            {submitError}
          </Alert>
        )}

        {finishError && (
          <Alert
            severity="error"
            sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
          >
            {finishError}
          </Alert>
        )}

        {dictationVerified && (
          <Typography
            variant="caption"
            sx={{
              color: statusColors.success,
              fontWeight: 540,
              lineHeight: 1.5,
            }}
          >
            <FormattedMessage defaultMessage="Your shortcut, microphone, and transcription path all worked together. Select Finish setup to open mausVoice." />
          </Typography>
        )}
      </Stack>
    </OnboardingFormLayout>
  );
};

const resolveDictateCombo = (
  hotkeyById: ReturnType<typeof useAppStore.getState>["hotkeyById"],
): string[] => {
  const combos = getHotkeyCombosForAction(
    { hotkeyById } as Parameters<typeof getHotkeyCombosForAction>[0],
    DICTATE_HOTKEY,
  );
  return combos.length > 0 ? combos[0] : EMPTY_COMBO;
};

const useVerifiedDictationCelebration = (
  lastOutcome: ReturnType<
    typeof useAppStore.getState
  >["onboarding"]["lastDictationOutcome"],
  practiceText: string,
  setPracticeText: (value: string) => void,
  setTypedWithoutDictation: (value: boolean) => void,
) => {
  const lastCelebratedSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (!lastOutcome) return;
    if (lastOutcome.status !== "completed") {
      produceAppState((draft) => {
        if (draft.confettiCounter > 0) draft.confettiCounter = 0;
      });
      return;
    }
    if (lastOutcome.seq === lastCelebratedSeqRef.current) {
      return;
    }
    lastCelebratedSeqRef.current = lastOutcome.seq;
    setTypedWithoutDictation(false);
    if (lastOutcome.text && practiceText.trim().length === 0) {
      setPracticeText(lastOutcome.text);
    }
    produceAppState((draft) => {
      draft.confettiCounter += 1;
    });
  }, [lastOutcome, practiceText, setPracticeText, setTypedWithoutDictation]);
};

const TutorialActions = ({
  actionsBusy,
  dictationVerified,
  finishing,
  onComplete,
}: {
  actionsBusy: boolean;
  dictationVerified: boolean;
  finishing: boolean;
  onComplete: (outcome: "completed" | "skipped") => void;
}) => (
  <Stack
    direction="row"
    spacing={1}
    useFlexGap
    sx={{
      alignItems: "center",
      justifyContent: "flex-end",
      flexWrap: "wrap",
    }}
  >
    <Button
      onClick={() => onComplete("skipped")}
      disabled={actionsBusy}
      sx={{ color: "text.secondary", whiteSpace: "nowrap" }}
    >
      <FormattedMessage defaultMessage="Skip tutorial" />
    </Button>
    <OnboardingContinueButton
      onClick={() => onComplete("completed")}
      disabled={actionsBusy || !dictationVerified}
      loading={finishing}
      label={<FormattedMessage defaultMessage="Finish setup" />}
    />
  </Stack>
);

export const TutorialForm = () => {
  const intl = useIntl();
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [template, setTemplate] = useState<PracticeTemplate>("message");
  const [practiceText, setPracticeText] = useState("");
  const [typedWithoutDictation, setTypedWithoutDictation] = useState(false);

  const overlayPhase = useAppStore((state) => state.overlayPhase);
  const lastOutcome = useAppStore(
    (state) => state.onboarding.lastDictationOutcome,
  );
  const transcription = useAppStore((state) => state.settings.aiTranscription);
  const apiKeysStatus = useAppStore((state) => state.settings.apiKeysStatus);
  const effectiveMode = useAppStore(getEffectiveTranscriptionMode);
  const apiKeyById = useAppStore((state) => state.apiKeyById);
  const userName = useAppStore(
    (state) =>
      state.onboarding.firstName.trim() || state.onboarding.name.trim(),
  );
  const hotkeyById = useAppStore((state) => state.hotkeyById);

  const lifecycle = useTutorialLifecycle({
    effectiveMode,
    transcription,
    apiKeysStatus,
    intl,
  });
  const dictateCombo = useMemo(
    () => resolveDictateCombo(hotkeyById),
    [hotkeyById],
  );
  const readiness = useMemo(
    () =>
      getTutorialReadiness({
        effectiveMode,
        transcription,
        apiKeyById,
        apiKeysStatus,
      }),
    [effectiveMode, transcription, apiKeyById, apiKeysStatus],
  );

  const dictationVerified = lastOutcome?.status === "completed";
  const verifiedWordCount = dictationVerified
    ? countWords(lastOutcome.text ?? practiceText)
    : 0;

  useVerifiedDictationCelebration(
    lastOutcome,
    practiceText,
    setPracticeText,
    setTypedWithoutDictation,
  );

  const handlePracticeChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextValue = event.target.value;
    setPracticeText(nextValue);
    if (!dictationVerified && nextValue.trim().length > 0) {
      setTypedWithoutDictation(true);
    }
  };

  const handleRetryPractice = () => {
    trackButtonClick("onboarding_tutorial_retry");
    clearOnboardingDictationOutcome();
    setPracticeText("");
    setTypedWithoutDictation(false);
    inputRef.current?.focus();
  };

  const handleRetryReadiness = () => {
    void (effectiveMode === "local"
      ? refreshLocalTranscriptionModelStatuses()
      : loadApiKeys({ force: true }));
  };

  const handleTemplateKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextIndex =
      (index + delta + PRACTICE_TEMPLATES.length) % PRACTICE_TEMPLATES.length;
    setTemplate(PRACTICE_TEMPLATES[nextIndex]);
    tabRefs.current[nextIndex]?.focus();
  };

  const actions = (
    <TutorialActions
      actionsBusy={
        lifecycle.finishing ||
        lifecycle.retryingSubmit ||
        !lifecycle.submitSucceeded
      }
      dictationVerified={dictationVerified}
      finishing={lifecycle.finishing}
      onComplete={(outcome) => void lifecycle.completeOnboarding(outcome)}
    />
  );

  return (
    <DualPaneLayout
      flex={[0.98, 1.02]}
      left={
        <TutorialInstructionsPane
          actions={actions}
          dictateCombo={dictateCombo}
          readiness={readiness}
          effectiveMode={effectiveMode}
          modelStatusesError={
            transcription.localModelManagement.modelStatusesError
          }
          submitError={lifecycle.submitError}
          retryingSubmit={lifecycle.retryingSubmit}
          finishing={lifecycle.finishing}
          finishError={lifecycle.finishError}
          dictationVerified={dictationVerified}
          onRetryReadiness={handleRetryReadiness}
          onRetrySubmit={() => void lifecycle.runInitialSubmit()}
        />
      }
      right={
        <TutorialPracticeCard
          template={template}
          onTemplateChange={setTemplate}
          onTemplateKeyDown={handleTemplateKeyDown}
          tabRefs={tabRefs}
          inputRef={inputRef}
          practiceText={practiceText}
          onPracticeChange={handlePracticeChange}
          userName={userName}
          readiness={readiness}
          dictationVerified={dictationVerified}
          verifiedWordCount={verifiedWordCount}
          isListening={overlayPhase === "recording"}
          isTranscribing={overlayPhase === "loading"}
          lastOutcome={lastOutcome}
          typedWithoutDictation={typedWithoutDictation}
          onRetryPractice={handleRetryPractice}
          dictateCombo={dictateCombo}
        />
      }
      narrowActions={actions}
      stackBelowMd
    />
  );
};

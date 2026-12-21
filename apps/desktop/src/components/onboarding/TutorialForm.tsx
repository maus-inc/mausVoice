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
  Chip,
  CircularProgress,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { countWords } from "@maus-inc/utilities";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useNavigate } from "react-router-dom";
import {
  clearOnboardingDictationOutcome,
  finishOnboarding,
  goToOnboardingPage,
  submitOnboarding,
} from "../../actions/onboarding.actions";
import { refreshLocalTranscriptionModelStatuses } from "../../actions/settings-local-transcription.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { isLocalTranscriptionModelSelectable } from "../../state/settings.state";
import { produceAppState, useAppStore } from "../../store";
import { hairline, premiumSurface } from "../../styles/shadows";
import { cssTransition } from "../../styles/motion";
import {
  trackButtonClick,
  trackOnboardingOutcome,
} from "../../utils/analytics.utils";
import { isApiKeyUsable } from "../../utils/api-key.utils";
import {
  DICTATE_HOTKEY,
  getHotkeyCombosForAction,
} from "../../utils/keyboard.utils";
import { LOCAL_MODEL_OPTIONS } from "../../utils/local-transcription.utils";
import { getEffectiveTranscriptionMode } from "../../utils/user.utils";
import { HotkeyBadge } from "../common/HotkeyBadge";
import {
  BackButton,
  DualPaneLayout,
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";

type PracticeTemplate = "message" | "email";

const EMPTY_COMBO: string[] = [];
const PRACTICE_TEMPLATES: readonly PracticeTemplate[] = ["message", "email"];

export const TutorialForm = () => {
  const intl = useIntl();
  const navigate = useNavigate();
  const isDark = useIsDarkMode();
  const mountedRef = useRef(true);
  const intlRef = useRef(intl);
  intlRef.current = intl;
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const lastCelebratedSeqRef = useRef<number | null>(null);

  const [template, setTemplate] = useState<PracticeTemplate>("message");
  const [practiceText, setPracticeText] = useState("");
  const [typedWithoutDictation, setTypedWithoutDictation] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [retryingSubmit, setRetryingSubmit] = useState(false);

  const overlayPhase = useAppStore((state) => state.overlayPhase);
  const lastOutcome = useAppStore(
    (state) => state.onboarding.lastDictationOutcome,
  );
  const transcription = useAppStore((state) => state.settings.aiTranscription);
  const effectiveMode = useAppStore(getEffectiveTranscriptionMode);
  const apiKeyById = useAppStore((state) => state.apiKeyById);
  const userName = useAppStore(
    (state) =>
      state.onboarding.firstName.trim() || state.onboarding.name.trim(),
  );
  const hotkeyById = useAppStore((state) => state.hotkeyById);
  const dictateCombo = useMemo(() => {
    const combos = getHotkeyCombosForAction(
      { hotkeyById } as Parameters<typeof getHotkeyCombosForAction>[0],
      DICTATE_HOTKEY,
    );
    return combos.length > 0 ? combos[0] : EMPTY_COMBO;
  }, [hotkeyById]);

  const hasReadyLocalModel = useMemo(
    () =>
      LOCAL_MODEL_OPTIONS.some((option) =>
        isLocalTranscriptionModelSelectable(transcription, option.value),
      ),
    [transcription],
  );

  const hasReadyApiKey = useMemo(() => {
    if (!transcription.selectedApiKeyId) return false;
    return isApiKeyUsable(apiKeyById[transcription.selectedApiKeyId]);
  }, [apiKeyById, transcription.selectedApiKeyId]);

  const engineNotReady =
    effectiveMode === "local"
      ? transcription.localModelManagement.modelStatusesLoaded &&
        !hasReadyLocalModel
      : !hasReadyApiKey;

  const dictationVerified = lastOutcome?.status === "completed";
  const verifiedWordCount = useMemo(() => {
    if (!dictationVerified) return 0;
    return countWords(lastOutcome.text ?? practiceText);
  }, [dictationVerified, lastOutcome?.text, practiceText]);

  const runInitialSubmit = useCallback(async () => {
    setRetryingSubmit(true);
    setSubmitError(null);
    try {
      const saved = await submitOnboarding();
      if (!saved && mountedRef.current) {
        setSubmitError(
          intlRef.current.formatMessage({
            defaultMessage:
              "We could not save your setup preferences yet. You can retry before finishing.",
          }),
        );
      }
    } catch (error) {
      if (mountedRef.current) {
        setSubmitError(
          error instanceof Error
            ? error.message
            : intlRef.current.formatMessage({
                defaultMessage: "We could not save your setup preferences yet.",
              }),
        );
      }
    } finally {
      if (mountedRef.current) {
        setRetryingSubmit(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    clearOnboardingDictationOutcome();
    produceAppState((draft) => {
      draft.onboarding.dictationOverrideEnabled = true;
    });
    void runInitialSubmit();

    return () => {
      mountedRef.current = false;
      produceAppState((draft) => {
        draft.onboarding.dictationOverrideEnabled = false;
        draft.onboarding.lastDictationOutcome = null;
      });
    };
  }, [runInitialSubmit]);

  useEffect(() => {
    if (effectiveMode !== "local") return;
    void refreshLocalTranscriptionModelStatuses();
  }, [effectiveMode]);

  useEffect(() => {
    if (
      lastOutcome?.status === "completed" &&
      lastOutcome.seq !== lastCelebratedSeqRef.current
    ) {
      lastCelebratedSeqRef.current = lastOutcome.seq;
      setTypedWithoutDictation(false);
      if (lastOutcome.text && practiceText.trim().length === 0) {
        setPracticeText(lastOutcome.text);
      }
      produceAppState((draft) => {
        draft.confettiCounter += 1;
      });
    }
  }, [lastOutcome, practiceText]);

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

  const handleFixEngine = () => {
    trackButtonClick("onboarding_tutorial_fix_engine");
    goToOnboardingPage("chooseTranscription");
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

  const completeOnboarding = async (
    tutorialOutcome: "completed" | "skipped",
  ) => {
    if (finishing) return;
    setFinishing(true);
    setFinishError(null);
    trackButtonClick(
      tutorialOutcome === "completed"
        ? "onboarding_tutorial_finish"
        : "onboarding_tutorial_skip",
    );
    try {
      const saved = await finishOnboarding({ tutorialOutcome });
      if (!saved) {
        if (mountedRef.current) {
          setFinishError(
            intl.formatMessage({
              defaultMessage:
                "Could not finish setup right now. Please try again.",
            }),
          );
        }
        return;
      }
      trackOnboardingOutcome(
        "tutorial",
        tutorialOutcome === "completed" ? "complete" : "skip",
      );
      navigate("/dashboard", { replace: true });
    } catch (error) {
      if (mountedRef.current) {
        setFinishError(
          error instanceof Error
            ? error.message
            : intl.formatMessage({
                defaultMessage:
                  "Could not finish setup right now. Please try again.",
              }),
        );
      }
    } finally {
      if (mountedRef.current) {
        setFinishing(false);
      }
    }
  };

  const isListening = overlayPhase === "recording";
  const isTranscribing = overlayPhase === "loading";

  const statusChip = dictationVerified ? (
    <Chip
      size="small"
      color="success"
      icon={<Check size={12} strokeWidth={2.2} />}
      label={
        <FormattedMessage
          defaultMessage="Dictation verified ({count, plural, one {# word} other {# words}})"
          values={{ count: verifiedWordCount }}
        />
      }
    />
  ) : isListening ? (
    <Chip
      size="small"
      color="primary"
      icon={<Mic size={12} strokeWidth={1.9} />}
      label={<FormattedMessage defaultMessage="Listening" />}
    />
  ) : isTranscribing ? (
    <Chip
      size="small"
      icon={<CircularProgress size={11} aria-hidden="true" />}
      label={<FormattedMessage defaultMessage="Transcribing" />}
    />
  ) : lastOutcome?.status === "failed" ? (
    <Chip
      size="small"
      color="error"
      icon={<TriangleAlert size={12} strokeWidth={2} />}
      label={<FormattedMessage defaultMessage="Dictation failed" />}
    />
  ) : lastOutcome?.status === "empty" ? (
    <Chip
      size="small"
      color="warning"
      label={<FormattedMessage defaultMessage="No speech detected" />}
    />
  ) : lastOutcome?.status === "cancelled" ? (
    <Chip
      size="small"
      variant="outlined"
      label={<FormattedMessage defaultMessage="Cancelled" />}
    />
  ) : (
    <Chip
      size="small"
      variant="outlined"
      label={<FormattedMessage defaultMessage="Ready to test" />}
    />
  );

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Button
            onClick={() => void completeOnboarding("skipped")}
            disabled={finishing}
            sx={{ color: "text.secondary" }}
          >
            <FormattedMessage defaultMessage="Skip tutorial" />
          </Button>
          <OnboardingContinueButton
            onClick={() => void completeOnboarding("completed")}
            disabled={finishing || !dictationVerified}
            loading={finishing}
            label={<FormattedMessage defaultMessage="Finish setup" />}
          />
        </Stack>
      }
    >
      <Stack spacing={2.25}>
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Try your first dictation" />}
          subtitle={
            <FormattedMessage
              defaultMessage="Click in the practice field, hold {shortcut}, say a short sentence, then release."
              values={{
                shortcut: (
                  <HotkeyBadge
                    key="shortcut"
                    keys={dictateCombo}
                    appearance="classic"
                    sx={{
                      verticalAlign: "middle",
                      ml: 0.25,
                      mr: 0.1,
                      mt: "-2px",
                    }}
                  />
                ),
              }}
            />
          }
        />

        {engineNotReady && (
          <Alert
            severity="warning"
            sx={{ boxShadow: "none" }}
            action={
              <Button color="inherit" size="small" onClick={handleFixEngine}>
                {effectiveMode === "local" ? (
                  <FormattedMessage defaultMessage="Choose model" />
                ) : (
                  <FormattedMessage defaultMessage="Add key" />
                )}
              </Button>
            }
          >
            {effectiveMode === "local" ? (
              <FormattedMessage defaultMessage="No local model is downloaded yet. Download a model before testing dictation, or skip the tutorial for now." />
            ) : (
              <FormattedMessage defaultMessage="No transcription API key is connected yet. Connect a key before testing dictation, or skip the tutorial for now." />
            )}
          </Alert>
        )}

        {submitError && (
          <Alert
            severity="warning"
            sx={{ boxShadow: "none" }}
            action={
              <Button
                color="inherit"
                size="small"
                disabled={retryingSubmit}
                onClick={() => void runInitialSubmit()}
              >
                <FormattedMessage defaultMessage="Retry" />
              </Button>
            }
          >
            {submitError}
          </Alert>
        )}

        {finishError && (
          <Alert severity="error" sx={{ boxShadow: "none" }}>
            {finishError}
          </Alert>
        )}

        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          {dictationVerified ? (
            <FormattedMessage defaultMessage="Your shortcut, microphone, and transcription path all worked together. Select Finish setup to open mausVoice." />
          ) : (
            <FormattedMessage defaultMessage="Only a real dictation marks this check complete. You can also skip this step and test later in any app." />
          )}
        </Typography>
      </Stack>
    </OnboardingFormLayout>
  );

  const rightContent = (
    <Stack
      spacing={2}
      sx={{
        bgcolor: "background.default",
        border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
        boxShadow: isDark
          ? premiumSurface.dark.rest
          : premiumSurface.light.rest,
        borderRadius: 3,
        p: { xs: 2.5, sm: 3 },
        width: "100%",
        maxWidth: 440,
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        sx={{
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
        }}
      >
        <Box
          role="tablist"
          aria-label={intl.formatMessage({
            defaultMessage: "Practice format",
          })}
          sx={{
            display: "inline-flex",
            gap: 0.5,
            p: 0.5,
            borderRadius: 999,
            bgcolor: "level2",
          }}
        >
          {PRACTICE_TEMPLATES.map((key, index) => {
            const active = template === key;
            const Icon = key === "message" ? MessageSquare : Mail;
            return (
              <Box
                component="button"
                ref={(el: HTMLButtonElement | null) => {
                  tabRefs.current[index] = el;
                }}
                key={key}
                id={`tutorial-tab-${key}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="tutorial-practice-panel"
                tabIndex={active ? 0 : -1}
                onClick={() => setTemplate(key)}
                onKeyDown={(event) => handleTemplateKeyDown(event, index)}
                sx={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 0.75,
                  px: 1.5,
                  py: 0.5,
                  border: 0,
                  borderRadius: 999,
                  font: "inherit",
                  fontSize: "0.78rem",
                  fontWeight: active ? 600 : 500,
                  cursor: "pointer",
                  bgcolor: active ? "background.paper" : "transparent",
                  color: active ? "text.primary" : "text.secondary",
                  transition: cssTransition("background-color"),
                }}
              >
                <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
                {key === "message" ? (
                  <FormattedMessage defaultMessage="Message" />
                ) : (
                  <FormattedMessage defaultMessage="Email" />
                )}
              </Box>
            );
          })}
        </Box>
        {statusChip}
      </Stack>

      <Box
        id="tutorial-practice-panel"
        role="tabpanel"
        aria-labelledby={`tutorial-tab-${template}`}
        sx={{
          borderRadius: 2.5,
          bgcolor: "level1",
          border: isDark ? hairline.dark(0.07) : hairline.light(0.07),
          p: 2,
        }}
      >
        {template === "email" && (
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
        )}

        <TextField
          inputRef={inputRef}
          multiline
          minRows={4}
          fullWidth
          variant="standard"
          value={practiceText}
          onChange={handlePracticeChange}
          label={
            template === "message"
              ? intl.formatMessage({ defaultMessage: "Practice message" })
              : intl.formatMessage({ defaultMessage: "Practice email" })
          }
          placeholder={intl.formatMessage(
            {
              defaultMessage:
                'Click here, hold your shortcut, and say: "Hi, this is {name} testing mausVoice."',
            },
            {
              name: userName || intl.formatMessage({ defaultMessage: "me" }),
            },
          )}
          slotProps={{
            input: { disableUnderline: true },
            inputLabel: { shrink: true },
          }}
        />
      </Box>

      {typedWithoutDictation && !dictationVerified && (
        <Alert severity="info" sx={{ boxShadow: "none" }}>
          <FormattedMessage defaultMessage="Typed text does not verify dictation. Hold your shortcut and speak to complete this test." />
        </Alert>
      )}

      {lastOutcome?.status === "empty" && (
        <Alert
          severity="warning"
          sx={{ boxShadow: "none" }}
          action={
            <Button
              color="inherit"
              size="small"
              startIcon={<RefreshCw size={13} strokeWidth={1.9} />}
              onClick={handleRetryPractice}
            >
              <FormattedMessage defaultMessage="Try again" />
            </Button>
          }
        >
          <FormattedMessage defaultMessage="Nothing was transcribed from that recording. Speak closer to the microphone and try again." />
        </Alert>
      )}

      {lastOutcome?.status === "failed" && (
        <Alert
          severity="error"
          sx={{ boxShadow: "none" }}
          action={
            <Button
              color="inherit"
              size="small"
              startIcon={<RefreshCw size={13} strokeWidth={1.9} />}
              onClick={handleRetryPractice}
            >
              <FormattedMessage defaultMessage="Try again" />
            </Button>
          }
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
      )}

      {lastOutcome?.status === "cancelled" && (
        <Alert
          severity="info"
          sx={{ boxShadow: "none" }}
          action={
            <Button color="inherit" size="small" onClick={handleRetryPractice}>
              <FormattedMessage defaultMessage="Try again" />
            </Button>
          }
        >
          <FormattedMessage defaultMessage="Dictation was cancelled. Hold your shortcut when you are ready to try again." />
        </Alert>
      )}

      {dictationVerified && (
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <Stack
            direction="row"
            spacing={0.75}
            sx={{ alignItems: "center", color: "success.main" }}
          >
            <Check size={16} strokeWidth={2.2} aria-hidden="true" />
            <Typography variant="caption" sx={{ fontWeight: 600 }}>
              <FormattedMessage defaultMessage="Real dictation confirmed" />
            </Typography>
          </Stack>
          <Button size="small" variant="text" onClick={handleRetryPractice}>
            <FormattedMessage defaultMessage="Try again" />
          </Button>
        </Stack>
      )}
    </Stack>
  );

  return (
    <DualPaneLayout
      flex={[1, 1.15]}
      left={form}
      right={rightContent}
      rightSx={{ bgcolor: "level1" }}
      stackBelowMd
    />
  );
};

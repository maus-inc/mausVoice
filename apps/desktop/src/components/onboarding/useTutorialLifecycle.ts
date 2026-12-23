import { useCallback, useEffect, useRef, useState } from "react";
import type { IntlShape } from "react-intl";
import { useNavigate } from "react-router-dom";
import { loadApiKeys } from "../../actions/api-key.actions";
import {
  clearOnboardingDictationOutcome,
  finishOnboarding,
  submitOnboarding,
} from "../../actions/onboarding.actions";
import {
  refreshLocalTranscriptionModelStatuses,
  selectValidLocalTranscriptionFallbackModel,
} from "../../actions/settings-local-transcription.actions";
import {
  isLocalTranscriptionModelSelectable,
  type SettingsState,
} from "../../state/settings.state";
import { produceAppState } from "../../store";
import {
  trackButtonClick,
  trackOnboardingOutcome,
} from "../../utils/analytics.utils";
import {
  LOCAL_MODEL_OPTIONS,
  normalizeLocalWhisperModel,
} from "../../utils/local-transcription.utils";
import type { TranscriptionMode } from "../../types/ai.types";
import type { ActionStatus } from "../../types/state.types";

const extractErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback;

export const useTutorialLifecycle = ({
  effectiveMode,
  transcription,
  apiKeysStatus,
  intl,
}: {
  effectiveMode: TranscriptionMode;
  transcription: SettingsState["aiTranscription"];
  apiKeysStatus: ActionStatus;
  intl: IntlShape;
}) => {
  const navigate = useNavigate();
  const mountedRef = useRef(true);
  const intlRef = useRef(intl);
  intlRef.current = intl;

  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [retryingSubmit, setRetryingSubmit] = useState(false);
  const [submitSucceeded, setSubmitSucceeded] = useState(false);
  const finishingRef = useRef(false);
  const retryingSubmitRef = useRef(false);
  const submitSucceededRef = useRef(false);

  const runInitialSubmit = useCallback(async () => {
    if (finishingRef.current || retryingSubmitRef.current) return;
    retryingSubmitRef.current = true;
    setRetryingSubmit(true);
    setSubmitError(null);
    try {
      const saved = await submitOnboarding();
      if (saved) {
        submitSucceededRef.current = true;
        if (mountedRef.current) {
          setSubmitSucceeded(true);
        }
      } else if (mountedRef.current) {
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
          extractErrorMessage(
            error,
            intlRef.current.formatMessage({
              defaultMessage: "We could not save your setup preferences yet.",
            }),
          ),
        );
      }
    } finally {
      retryingSubmitRef.current = false;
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
    if (effectiveMode === "local") {
      void refreshLocalTranscriptionModelStatuses();
      return;
    }
    if (apiKeysStatus === "idle") {
      void loadApiKeys();
    }
  }, [effectiveMode, apiKeysStatus]);

  const statusesLoaded = transcription.localModelManagement.modelStatusesLoaded;
  const selectedModel = normalizeLocalWhisperModel(transcription.modelSize);
  const selectedModelSelectable = isLocalTranscriptionModelSelectable(
    transcription,
    selectedModel,
  );
  const hasAnySelectableLocalModel = LOCAL_MODEL_OPTIONS.some((option) =>
    isLocalTranscriptionModelSelectable(transcription, option.value),
  );
  useEffect(() => {
    if (
      effectiveMode !== "local" ||
      !statusesLoaded ||
      selectedModelSelectable ||
      !hasAnySelectableLocalModel
    ) {
      return;
    }
    void selectValidLocalTranscriptionFallbackModel().catch((error) => {
      console.error("Local transcription model fallback failed", error);
    });
  }, [
    effectiveMode,
    statusesLoaded,
    selectedModelSelectable,
    hasAnySelectableLocalModel,
  ]);

  const reportFinishFailure = (error: unknown) => {
    if (!mountedRef.current) return;
    setFinishError(
      extractErrorMessage(
        error,
        intl.formatMessage({
          defaultMessage: "Could not finish setup right now. Please try again.",
        }),
      ),
    );
  };

  const completeOnboarding = async (
    tutorialOutcome: "completed" | "skipped",
  ) => {
    if (
      finishingRef.current ||
      retryingSubmitRef.current ||
      !submitSucceededRef.current
    ) {
      return;
    }
    finishingRef.current = true;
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
        reportFinishFailure(null);
        return;
      }
      trackOnboardingOutcome(
        "tutorial",
        tutorialOutcome === "completed" ? "complete" : "skip",
      );
      navigate("/dashboard", { replace: true });
    } catch (error) {
      reportFinishFailure(error);
    } finally {
      finishingRef.current = false;
      if (mountedRef.current) {
        setFinishing(false);
      }
    }
  };

  return {
    finishing,
    finishError,
    submitError,
    retryingSubmit,
    submitSucceeded,
    runInitialSubmit,
    completeOnboarding,
  };
};

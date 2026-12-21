import { useCallback, useEffect, useRef, useState } from "react";
import type { IntlShape } from "react-intl";
import { useNavigate } from "react-router-dom";
import { loadApiKeys } from "../../actions/api-key.actions";
import {
  clearOnboardingDictationOutcome,
  finishOnboarding,
  submitOnboarding,
} from "../../actions/onboarding.actions";
import { refreshLocalTranscriptionModelStatuses } from "../../actions/settings-local-transcription.actions";
import { produceAppState } from "../../store";
import {
  trackButtonClick,
  trackOnboardingOutcome,
} from "../../utils/analytics.utils";
import type { TranscriptionMode } from "../../types/ai.types";
import type { ActionStatus } from "../../types/state.types";

const extractErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback;

export const useTutorialLifecycle = ({
  effectiveMode,
  apiKeysStatus,
  intl,
}: {
  effectiveMode: TranscriptionMode;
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
          extractErrorMessage(
            error,
            intlRef.current.formatMessage({
              defaultMessage: "We could not save your setup preferences yet.",
            }),
          ),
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
    if (effectiveMode === "local") {
      void refreshLocalTranscriptionModelStatuses();
      return;
    }
    if (apiKeysStatus === "idle") {
      void loadApiKeys();
    }
  }, [effectiveMode, apiKeysStatus]);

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
          extractErrorMessage(
            error,
            intl.formatMessage({
              defaultMessage:
                "Could not finish setup right now. Please try again.",
            }),
          ),
        );
      }
    } finally {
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
    runInitialSubmit,
    completeOnboarding,
  };
};

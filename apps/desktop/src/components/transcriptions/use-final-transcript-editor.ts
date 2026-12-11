import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { IntlShape } from "react-intl";
import { showErrorSnackbar, showSnackbar } from "../../actions/app.actions";
import { saveCorrectedTranscript } from "../../actions/auto-learn.actions";

type DictionaryOutcome = {
  learnedTerms: string[];
  failedTerms: number;
  dictionarySuppressed: boolean;
};

const describeDictionaryOutcome = (
  intl: IntlShape,
  { learnedTerms, failedTerms, dictionarySuppressed }: DictionaryOutcome,
): { message: string; mode: "success" | "error" } => {
  if (learnedTerms.length === 1 && failedTerms === 0) {
    return {
      message: intl.formatMessage(
        { defaultMessage: 'Added "{term}" to your dictionary' },
        { term: learnedTerms[0] },
      ),
      mode: "success",
    };
  }
  if (learnedTerms.length > 0 && failedTerms === 0) {
    return {
      message: intl.formatMessage(
        { defaultMessage: "Added {count} words to your dictionary" },
        { count: learnedTerms.length },
      ),
      mode: "success",
    };
  }
  if (learnedTerms.length > 0) {
    return {
      message: intl.formatMessage(
        {
          defaultMessage:
            "Added {added} words to your dictionary ({failed} failed)",
        },
        { added: learnedTerms.length, failed: failedTerms },
      ),
      mode: "success",
    };
  }
  if (failedTerms > 0) {
    return {
      message: intl.formatMessage({
        defaultMessage:
          "Transcript updated, but the corrected words could not be added to your dictionary.",
      }),
      mode: "error",
    };
  }
  if (dictionarySuppressed) {
    // Auto-learn was on and the glossary write was refused, so an empty
    // `learnedTerms` here is a policy decision rather than a correction that
    // taught nothing. Saying "Transcript updated" and stopping there leaves
    // the user reading a promise the mode does not keep.
    return {
      message: intl.formatMessage({
        defaultMessage:
          "Transcript updated. Nothing was added to your dictionary because Incognito is on.",
      }),
      mode: "success",
    };
  }
  return {
    message: intl.formatMessage({ defaultMessage: "Transcript updated" }),
    mode: "success",
  };
};

export type FinalTranscriptEditor = {
  isEditingFinal: boolean;
  finalDraft: string;
  setFinalDraft: (value: string) => void;
  isSavingFinal: boolean;
  saveFeedback: {
    message: string;
    mode: "success" | "error";
    earlier: boolean;
  } | null;
  clearSaveFeedback: () => void;
  finalDraftRef: RefObject<HTMLTextAreaElement | null>;
  startEditingFinal: () => void;
  cancelEditingFinal: () => void;
  handleSaveFinal: () => Promise<void>;
};

/**
 * Inline editing of the final transcript. The field is focused after commit
 * rather than with a DOM `autoFocus` prop: `autoFocus` fires as an attribute
 * and cannot be deferred, so it races anything that moves focus in the same
 * commit. This mirrors ContextMenu's own rule. The field renders only while
 * editing, so the effect is keyed on `isEditingFinal` rather than `[]`: this
 * dialog stays mounted for the whole app lifetime, so a mount-only effect
 * would never fire.
 */
export const useFinalTranscriptEditor = ({
  transcriptionId,
  open,
  finalTranscriptText,
  intl,
}: {
  transcriptionId: string | undefined;
  open: boolean;
  finalTranscriptText: string;
  intl: IntlShape;
}): FinalTranscriptEditor => {
  const [isEditingFinal, setIsEditingFinal] = useState(false);
  const [finalDraft, setFinalDraft] = useState("");
  const [isSavingFinal, setIsSavingFinal] = useState(false);
  const [saveFeedback, setSaveFeedback] =
    useState<FinalTranscriptEditor["saveFeedback"]>(null);
  const finalDraftRef = useRef<HTMLTextAreaElement | null>(null);
  const saveInFlight = useRef(false);
  const editorSession = useRef(0);
  const isOpen = useRef(open);

  useLayoutEffect(() => {
    editorSession.current += 1;
    isOpen.current = open;
    setSaveFeedback(null);
  }, [open, transcriptionId]);

  useEffect(() => {
    if (isEditingFinal) finalDraftRef.current?.focus();
  }, [isEditingFinal]);

  useEffect(() => {
    setIsEditingFinal(false);
    setFinalDraft("");
  }, [open, transcriptionId]);

  const startEditingFinal = () => {
    setFinalDraft(finalTranscriptText);
    setIsEditingFinal(true);
  };

  const cancelEditingFinal = () => {
    setIsEditingFinal(false);
    setFinalDraft("");
  };

  const handleSaveFinal = async () => {
    if (!transcriptionId || saveInFlight.current) {
      return;
    }

    // Saving unchanged text would perform a needless DB write and run the
    // full glossary extraction pipeline for nothing.
    if (finalDraft.trim() === finalTranscriptText.trim()) {
      cancelEditingFinal();
      return;
    }

    saveInFlight.current = true;
    const session = editorSession.current;
    setSaveFeedback(null);
    setIsSavingFinal(true);
    const report = (message: string, mode: "success" | "error") => {
      if (isOpen.current) {
        setSaveFeedback({
          message,
          mode,
          earlier: editorSession.current !== session,
        });
      } else if (mode === "error") {
        showErrorSnackbar(message);
      } else {
        showSnackbar(message, { mode });
      }
    };
    try {
      const outcome = await saveCorrectedTranscript({
        transcriptionId,
        correctedText: finalDraft,
      });
      // A save may finish after this dialog has been closed and reopened for
      // another transcript. Its result must not discard the newer editor.
      if (editorSession.current === session) cancelEditingFinal();
      const { message, mode } = describeDictionaryOutcome(intl, outcome);
      report(message, mode);
    } catch (error) {
      report(String(error), "error");
    } finally {
      saveInFlight.current = false;
      setIsSavingFinal(false);
    }
  };

  return {
    isEditingFinal,
    finalDraft,
    setFinalDraft,
    isSavingFinal,
    saveFeedback,
    clearSaveFeedback: () => setSaveFeedback(null),
    finalDraftRef,
    startEditingFinal,
    cancelEditingFinal,
    handleSaveFinal,
  };
};

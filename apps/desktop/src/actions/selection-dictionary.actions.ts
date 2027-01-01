import { invoke } from "@tauri-apps/api/core";
import type { IntlShape } from "react-intl";
import { getTermRepo } from "../repos";
import { getAppState } from "../store";
import { collectTermValues } from "../utils/app.utils";
import { getLogger } from "../utils/log.utils";
import { sendPillFlashMessage } from "../utils/overlay.utils";
import { createGlossaryTerms } from "./dictionary.actions";

// A paragraph-sized term can consume the recognition-prompt budget.
const MAX_SELECTED_TERM_LENGTH = 200;
// Longer than a routine confirmation: the warning contains an action the user
// needs to read. The pill can still be replaced by a later notification.
export const UNCONFIRMED_SELECTION_NOTICE_MS = 8_000;

// A state-only duplicate check can race before the first optimistic row is
// published. This set covers just concurrent hotkey requests in this renderer;
// it does not reconcile a rejected write or survive an app restart.
const pendingSelections = new Set<string>();

/**
 * The store is the cheap check, but it stays empty until the dictionary load
 * succeeds, so a stale or failed load would let a persisted term be added a
 * second time. When the store has not loaded, ask the database instead.
 */
const isAlreadyInDictionary = async (key: string): Promise<boolean> => {
  const state = getAppState();
  if (
    collectTermValues(state).some((value) => value.trim().toLowerCase() === key)
  ) {
    return true;
  }
  if (state.dictionary.status === "success") return false;
  try {
    const persisted = await getTermRepo().listTerms();
    return persisted.some(
      (term) => term.sourceValue.trim().toLowerCase() === key,
    );
  } catch {
    return false;
  }
};

export const addSelectedTextToDictionary = async (
  intl: IntlShape,
): Promise<void> => {
  let text: string;
  try {
    const selectedText = await invoke<string | null>("get_selected_text");
    if (!selectedText?.trim()) return;
    text = selectedText.trim();
  } catch {
    getLogger().error("Could not read selected text.");
    sendPillFlashMessage(
      intl.formatMessage({ defaultMessage: "Could not read the selection." }),
      { toastType: "error", duration: UNCONFIRMED_SELECTION_NOTICE_MS },
    );
    return;
  }

  if (text.length > MAX_SELECTED_TERM_LENGTH) {
    sendPillFlashMessage(
      intl.formatMessage({
        defaultMessage: "The selection is too long to add to the dictionary.",
      }),
    );
    return;
  }

  const key = text.toLowerCase();
  // Claim the key before the first await. A check made before an await and a
  // claim made after it cannot exclude each other, so a second hotkey press
  // would slip through the window this guard exists to close.
  if (pendingSelections.has(key)) return;
  pendingSelections.add(key);

  const warnUnconfirmed = () =>
    sendPillFlashMessage(
      intl.formatMessage({
        defaultMessage:
          "Check your dictionary; the selection may have been added.",
      }),
      { toastType: "error", duration: UNCONFIRMED_SELECTION_NOTICE_MS },
    );
  try {
    // Adaptive rather than state-only: see `isAlreadyInDictionary`.
    if (await isAlreadyInDictionary(key)) {
      sendPillFlashMessage(
        intl.formatMessage(
          { defaultMessage: '"{text}" is already in your dictionary' },
          { text },
        ),
      );
      return;
    }

    const { created, failed } = await createGlossaryTerms([text]);
    if (failed > 0) {
      warnUnconfirmed();
    } else if (created.length > 0) {
      sendPillFlashMessage(
        intl.formatMessage(
          { defaultMessage: 'Added "{text}" to dictionary' },
          { text },
        ),
      );
    }
  } catch {
    // Unexpected errors after dispatch cannot prove that the write failed.
    getLogger().error("Could not confirm dictionary addition.");
    warnUnconfirmed();
  } finally {
    pendingSelections.delete(key);
  }
};

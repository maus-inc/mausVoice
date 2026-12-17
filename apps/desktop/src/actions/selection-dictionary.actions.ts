import { invoke } from "@tauri-apps/api/core";
import type { IntlShape } from "react-intl";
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

export const addSelectedTextToDictionary = async (
  intl: IntlShape,
): Promise<void> => {
  let text: string;
  try {
    const selectedText = await invoke<string | null>("get_selected_text");
    if (!selectedText?.trim()) return;
    text = selectedText.trim();
  } catch (error) {
    getLogger().error(`Could not read selected text: ${error}`);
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
  // Do not claim "already in your dictionary" while the first write is still
  // pending: an optimistic row is not confirmation.
  if (pendingSelections.has(key)) return;

  // This state check avoids ordinary duplicate additions, but is not proof of
  // the outcome of an earlier unconfirmed write.
  if (
    collectTermValues(getAppState()).some(
      (value) => value.trim().toLowerCase() === key,
    )
  ) {
    sendPillFlashMessage(
      intl.formatMessage(
        { defaultMessage: '"{text}" is already in your dictionary' },
        { text },
      ),
    );
    return;
  }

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
  } catch (error) {
    // Unexpected errors after dispatch cannot prove that the write failed.
    getLogger().error(`Could not confirm dictionary addition: ${error}`);
    warnUnconfirmed();
  } finally {
    pendingSelections.delete(key);
  }
};

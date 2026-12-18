export type ToastType = "info" | "error";

const TOAST_ACTIONS = [
  "upgrade",
  "open_agent_settings",
  "open_post_processing_settings",
  "surface_window",
  "open_transcriptions",
  "confirm_cancel_transcription",
  "auto_learn_accept",
  "auto_learn_reject",
  "voice_typing_tip_try",
  "voice_typing_tip_setup",
  "voice_typing_tip_no_thanks",
  "copy_transcript_to_clipboard",
  "copied_checkmark",
] as const;

export type ToastAction = (typeof TOAST_ACTIONS)[number];

export type ToastActionPayload = {
  action: ToastAction;
  /**
   * The auto-learn or voice-typing proposal the clicked prompt belonged to.
   * A prompt can outlive its backing proposal, so handlers compare this id
   * with the currently visible proposal before acting.
   */
  proposalId?: string;
  /**
   * Correlation id for an action carrying short-lived in-memory data, such as
   * the transcript attached to the clipboard-fallback Copy button.
   */
  actionId?: string;
};

/**
 * Separates an action from its optional correlation id inside the pill's
 * action token.
 *
 * The native pill treats `action` as an opaque string: it stores it verbatim on
 * the flash and hands the same string back on a click, without parsing it. The
 * id therefore rides inside that token rather than beside it, which lets a
 * click identify its prompt or short-lived payload without a change to any of
 * the three pill crates. The token is only ever read back through
 * `decodeToastActionToken`.
 */
const ACTION_ID_SEPARATOR = "#";

const PROPOSAL_ACTIONS = new Set<ToastAction>([
  "auto_learn_accept",
  "auto_learn_reject",
  "voice_typing_tip_try",
  "voice_typing_tip_setup",
  "voice_typing_tip_no_thanks",
]);

/**
 * Encode an action and its optional correlation id as the single token the pill
 * echoes back. A token with no id stays exactly the bare action name, so an
 * action that has nothing to correlate keeps its previous wire form.
 */
export const encodeToastActionToken = (
  action: ToastAction,
  correlationId?: string,
): string =>
  correlationId === undefined
    ? action
    : `${action}${ACTION_ID_SEPARATOR}${correlationId}`;

/**
 * Read a token the pill echoed back into an action and its optional proposal
 * or transient-action id.
 *
 * A token this app did not produce (an unknown action, or one from a pill that
 * predates the id) is passed through as the action and matched against nothing,
 * which is exactly how an uncorrelatable click behaved before.
 */
export const decodeToastActionToken = (token: string): ToastActionPayload => {
  const separator = token.lastIndexOf(ACTION_ID_SEPARATOR);
  if (separator === -1) {
    return { action: token as ToastAction };
  }
  const name = token.slice(0, separator);
  if (!(TOAST_ACTIONS as readonly string[]).includes(name)) {
    return { action: token as ToastAction };
  }
  const action = name as ToastAction;
  const id = token.slice(separator + 1);
  return PROPOSAL_ACTIONS.has(action)
    ? { action, proposalId: id }
    : { action, actionId: id };
};

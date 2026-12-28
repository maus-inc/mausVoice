import type { ApiKeyProvider } from "@maus-inc/types";
import type { IntlShape } from "react-intl";
import { getProviderDisplayName } from "../components/settings/api-key-provider-config";
import {
  resolveTranscriptionSessionKind,
  type TranscriptionSessionKind,
} from "../sessions";
import type { AppState } from "../state/app.state";
import type { TranscriptionPrefs } from "../types/transcription-prefs.types";
import {
  getEffectiveTranscriptionMode,
  getSelectedTranscriptionProvider,
} from "./user.utils";

/**
 * What the user needs to be told about where their dictation audio goes, for the
 * configuration they have selected.
 *
 * `kind` is read from the same table that builds the session class, so the copy
 * cannot describe a session the app never creates. `providerName` is the bare
 * display name (for example "AssemblyAI"), never the `"API • AssemblyAI"`
 * session label, which would drop an untranslated fragment into translated copy.
 */
export type TranscriptionAudioDisclosure = {
  kind: TranscriptionSessionKind;
  providerName: string | null;
  /**
   * The provider id behind `providerName`, for surfaces that show its mark.
   *
   * Kept beside the name rather than re-derived at the call site: the name is
   * what the sentence says, and the id is only ever used to draw the provider's
   * own artwork. Null in exactly the cases `providerName` is.
   */
  provider: ApiKeyProvider | null;
};

/**
 * The bare display name of a provider, or null when it cannot be named.
 *
 * Every transcription-capable provider has a form config, so null only covers
 * a key row written by a newer build. A disclosure that cannot name its
 * provider stays hidden rather than crashing the surface that shows it, and a
 * summary row that cannot name it falls back to a state word.
 */
const readProviderName = (provider: ApiKeyProvider | null): string | null =>
  provider ? getProviderDisplayName(provider, "transcription") : null;

/**
 * The one gate every audio-transmission disclosure reads.
 *
 * The settings page, the dialog, the onboarding form and the cancel prompt used
 * to decide separately, and two of them disagreed: the page asked only whether
 * API mode was selected, while the prompt asked whether a provider could
 * actually be dispatched to. This answers from the selected provider and the
 * effective mode, which is what both surfaces mean to describe.
 *
 * The mode and provider are read without resolving the key, because onboarding
 * shows this before a key is saved, and a key that has not been typed yet does
 * not make the disclosure untrue.
 */
export const getTranscriptionAudioDisclosure = (
  state: AppState,
): TranscriptionAudioDisclosure => {
  const mode = getEffectiveTranscriptionMode(state);
  const provider = getSelectedTranscriptionProvider(state);
  const providerName = readProviderName(provider);
  const selectedKeyId = state.settings.aiTranscription.selectedApiKeyId;
  const selectedKey = selectedKeyId ? state.apiKeyById[selectedKeyId] : null;
  const transcriptionModel = selectedKey?.transcriptionModel ?? null;
  return {
    kind: resolveTranscriptionSessionKind({
      mode,
      provider,
      transcriptionModel,
      customStreamingConfig: selectedKey?.customStreamingConfig ?? null,
      baseUrl: selectedKey?.baseUrl ?? null,
    }),
    providerName,
    provider: providerName === null ? null : provider,
  };
};

/**
 * True when the copy should be shown at all. Local mode needs no disclosure:
 * nothing leaves the machine, so a warning there would describe a non-event.
 */
/** Build the same disclosure from a take-start snapshot rather than live settings. */
export const getTranscriptionAudioDisclosureForPrefs = (
  prefs: TranscriptionPrefs,
): TranscriptionAudioDisclosure => {
  if (prefs.mode === "local") {
    return { kind: "local", providerName: null, provider: null };
  }
  const providerName = readProviderName(prefs.provider);
  return {
    kind: resolveTranscriptionSessionKind({
      mode: prefs.mode,
      provider: prefs.provider,
      transcriptionModel: prefs.transcriptionModel,
      customStreamingConfig: prefs.customStreamingConfig ?? null,
      baseUrl: prefs.baseUrl ?? null,
    }),
    providerName,
    provider: providerName === null ? null : prefs.provider,
  };
};

export const disclosureIsVisible = (
  disclosure: TranscriptionAudioDisclosure,
): boolean => disclosure.kind !== "local" && disclosure.providerName !== null;

/**
 * Body of the "press cancel again" toast.
 *
 * Only a live-streaming provider already holds the audio at this point, so only
 * that case changes the wording. A batch provider uploads after recording stops,
 * so cancelling here has sent nothing and keeps the original prompt. Local mode
 * keeps it too.
 */
export const getCancelTranscriptPromptMessage = (
  disclosure: TranscriptionAudioDisclosure,
  intl: IntlShape,
): string => {
  if (disclosure.kind === "live-streaming" && disclosure.providerName) {
    return intl.formatMessage(
      {
        defaultMessage:
          "Press cancel again to discard. Audio already sent to {provider} can't be recalled.",
      },
      { provider: disclosure.providerName },
    );
  }
  return intl.formatMessage({
    defaultMessage: "Press cancel again to discard transcript",
  });
};

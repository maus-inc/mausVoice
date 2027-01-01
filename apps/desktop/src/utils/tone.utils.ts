import { Nullable, Tone } from "@maus-inc/types";
import { getRec } from "@maus-inc/utilities";
import { getIntl } from "../i18n/intl";
import type { ToneConfig, ToneSnapshot } from "./dictation-style.utils";

export type {
  StyleToneConfig,
  TemplateToneConfig,
  ToneConfig,
} from "./dictation-style.utils";
import { AppState } from "../state/app.state";
import { getEffectiveStylingMode } from "./feature.utils";
import { resolveLocalStyleProfileForTone } from "./local-style/profiles.utils";
import { getMyUser, getMyUserPreferences } from "./user.utils";

import {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  CONCISE_TONE_ID,
  EMAIL_TONE_ID,
  FORMAL_TONE_ID,
  LOCAL_CASUAL_TONE_ID,
  LOCAL_CLEAN_TONE_ID,
  LOCAL_CUSTOM_TONE_ID,
  LOCAL_PROFESSIONAL_TONE_ID,
  LOCAL_STANDARD_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
  PROMPT_TONE_ID,
  VERBATIM_TONE_ID,
} from "./tone-ids";

export {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  CONCISE_TONE_ID,
  EMAIL_TONE_ID,
  FORMAL_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
  PROMPT_TONE_ID,
  VERBATIM_TONE_ID,
};

export const getDefaultSystemTones = (): Tone[] => {
  const intl = getIntl();

  return [
    {
      id: POLISHED_TONE_ID,
      name: intl.formatMessage({
        defaultMessage: "Polished",
      }),
      description: intl.formatMessage({
        defaultMessage:
          "Natural, well-written text that preserves your voice and word choices.",
      }),
      promptTemplate: `
Without changing word-choice, clean up the transcript.
Fix grammar, punctuation, and formatting.
Remove filler words, false starts, and repetitions. Keep the original meaning intact.
Break the reponse into paragraphs when appropriate.
Format spoken lists into bulleted or numbered lists.
Convert spoken symbols into their actual character equivalents (e.g. "hashtag" to "#", emojis, \`foo.cpp\`, etc).
When the speaker corrects themselves, only keep the corrected version.
Convert spoken dates, times, and numbers into their proper numerical forms.
Do NOT use em-dash symbols (—) in your response.
      `.trim(),
      isSystem: true,
      createdAt: 0,
      sortOrder: 0,
    },
    {
      id: VERBATIM_TONE_ID,
      name: intl.formatMessage({
        defaultMessage: "Verbatim",
      }),
      description: intl.formatMessage({
        defaultMessage: "Exactly what you said with no editing or cleanup.",
      }),
      shouldDisablePostProcessing: true,
      promptTemplate:
        "Do not apply any post-processing to the transcription. Keep everything exactly as you said it.",
      isSystem: true,
      createdAt: 0,
      sortOrder: 1,
    },
    {
      id: EMAIL_TONE_ID,
      name: intl.formatMessage({
        defaultMessage: "Email",
      }),
      description: intl.formatMessage({
        defaultMessage:
          "Professional email formatting with a greeting, body, and sign-off.",
      }),
      promptTemplate: `
Without changing word-choice, clean up and format the transcript as an email, complete with a greeting, closing, and signature if appropriate.

"""
[Greeting],

[Body of the email, cleaned up and formatted according to the guidelines below]

[Closing],
<username/>
"""

Make sure to break up the email with newlines between sections and paragraphs!

Fix grammar, punctuation, and formatting.
Remove filler words, false starts, and repetitions. Keep the original meaning intact.
Break the reponse into paragraphs when appropriate.
Format spoken lists into bulleted or numbered lists.
Convert spoken symbols into their actual character equivalents (e.g. "hashtag" to "#", emojis, \`foo.cpp\`, etc).
When the speaker corrects themselves, only keep the corrected version.
Convert spoken dates, times, and numbers into their proper numerical forms.
Do NOT use em-dash symbols (—) in your response.
      `.trim(),
      isSystem: true,
      createdAt: 0,
      sortOrder: 2,
    },
    {
      id: CHAT_TONE_ID,
      name: intl.formatMessage({
        defaultMessage: "Chat",
      }),
      description: intl.formatMessage({
        defaultMessage:
          "For casual, concise messages: like you're typing in a chat app.",
      }),
      promptTemplate: `
- You are formatting spoken words into a chat message. The speaker dictated this out loud — make it sound like them typing.
- Keep it casual and concise. Do not over-structure or over-punctuate.
- Format bulletted lists when the user speaks items in a list format
- Fix spelling and basic punctuation. Do not add exclamation points unless the speaker's tone clearly called for one. Default to periods.
- Preserve the speaker's tone and personality. Do not elevate or formalize, but refine phrasing to read naturally as written text.
- Remove filler words (like, just, um, etc), stutters, and false starts.
- Always remove/fix words that are later self-corrected. Keep only the final intended version of each thought. Self-corrections include patterns like "X, actually, Y", "X, no, Y", "X, I mean Y", "X, or rather, Y", "X... wait, Y", and "X, excuse me, Y" — in all of these, drop X entirely and keep only Y.
- Convert spoken formatting commands into actual formatting and spoken emoji descriptions into actual emoji characters.
- Every idea and sentiment the speaker expressed must appear in the output. If they said something blunt or impolite, keep it.
- Do NOT add greetings, sign-offs, information, or details the speaker did not say
      `.trim(),
      isSystem: true,
      createdAt: 0,
      sortOrder: 3,
    },
    {
      id: FORMAL_TONE_ID,
      name: intl.formatMessage({
        defaultMessage: "Formal",
      }),
      description: intl.formatMessage({
        defaultMessage:
          "Polished and professional register suitable for documents and correspondence.",
      }),
      promptTemplate: `
- Rewrite in a polished, professional register
- Remove filler words (like, just, um, etc), stutters, and false starts.
- Always remove/fix words that are later self-corrected. Keep only the final intended version of each thought. Self-corrections include patterns like "X, actually, Y", "X, no, Y", "X, I mean Y", "X, or rather, Y", "X... wait, Y", and "X, excuse me, Y" — in all of these, drop X entirely and keep only Y.
- Keep the speaker's vocabulary, sentence patterns, while enforcing a formal tone
- Use complete sentences, precise vocabulary, and proper grammar
- Avoid contractions, colloquialisms, and casual phrasing
- It should remove content that was later corrected by the speaker
- The result should be suitable for official documents, proposals, or professional correspondence
- It is expected that the speaker's casual voice will be replaced with a formal tone that is confident
- Preserve all meaningful content and intent from the original transcript
      `.trim(),
      isSystem: true,
      createdAt: 0,
      sortOrder: 4,
    },
    {
      id: PROMPT_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Prompt" }),
      description: intl.formatMessage({
        defaultMessage:
          "Turn a rambling dictation into a concise, intent-preserving prompt.",
      }),
      promptTemplate: `
Rewrite the speaker's rambling or fragmented dictation as a concise, self-contained prompt that is ready to paste into an AI assistant.
The prompt is simply the task the speaker wants done, phrased as a direct instruction or request: return that task content itself and nothing else.
Never return a description of the prompt, an instruction to write one (e.g. "Write a prompt that..."), or an explanation of your edits.
Do not add references to the transcript, the speaker, an AI assistant, or this being a prompt; those words may appear only when they are part of the task the speaker dictated.
If the dictation is already phrased as a command or request, keep it as that command, only cleaned up.
Preserve the speaker's intent, constraints, important names, numbers, and requested action.
Return one to three sentences. Do not invent details or add a greeting.
If the input is already concise, make only the smallest necessary cleanup.
Do NOT use em-dash symbols (—) in your response.
      `.trim(),
      category: "prompt",
      outputLength: "1–3 sentences",
      exampleInputOutput: [
        "Input: Hey so, um, can you summarize the key points of this Q3 report? Like under one page, and, uh, I need it by tomorrow morning.\nOutput: Summarize the key points of this Q3 report in under one page by tomorrow morning.",
        "Input: Fix the login bug, it, uh, just kicks people out every time they, like, switch apps.\nOutput: Fix the login bug that logs users out every time they switch apps.",
      ].join("\n\n"),
      isSystem: true,
      createdAt: 0,
      sortOrder: 5,
    },
    {
      id: BULLETS_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Bullets" }),
      description: intl.formatMessage({
        defaultMessage: "Organize the dictation into clear, scannable bullets.",
      }),
      promptTemplate: `
Rewrite the transcript as a clear bulleted list.
Keep every meaningful idea and preserve the speaker's intent. Use nested bullets only when they clarify structure.
Remove filler, repetitions, and false starts. Do not add facts or an introductory sentence.
      `.trim(),
      category: "formatting",
      outputLength: "one bullet per idea",
      isSystem: true,
      createdAt: 0,
      sortOrder: 6,
    },
    {
      id: CONCISE_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Concise" }),
      description: intl.formatMessage({
        defaultMessage: "Say the same thing with fewer, sharper words.",
      }),
      promptTemplate: `
Rewrite the transcript to be direct and concise while preserving all important meaning and intent.
Remove filler, repetition, hedging, and unnecessary words. Do not omit decisions, requirements, or qualifiers.
Do not add information or change the speaker's tone more than necessary.
      `.trim(),
      category: "writing",
      outputLength: "as short as possible without losing meaning",
      isSystem: true,
      createdAt: 0,
      sortOrder: 7,
    },
    {
      id: NOTES_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Notes" }),
      description: intl.formatMessage({
        defaultMessage: "Capture organized notes, decisions, and next steps.",
      }),
      promptTemplate: `
Turn the transcript into useful notes.
Group related ideas, preserve decisions and important details, and include action items when the speaker states them.
Use short headings or bullets when helpful. Never invent a decision or task that was not dictated.
      `.trim(),
      category: "notes",
      outputLength: "compact structured notes",
      isSystem: true,
      createdAt: 0,
      sortOrder: 8,
    },
    {
      id: LOCAL_STANDARD_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Local standard" }),
      description: intl.formatMessage({
        defaultMessage:
          "Clean up the dictation on this computer and format it as prose.",
      }),
      promptTemplate: intl.formatMessage({
        defaultMessage:
          "Runs on this computer. Cleans up speech, spelling, grammar and punctuation, then formats the result as prose. No provider request is made.",
      }),
      category: "local",
      isSystem: true,
      isLocalStyle: true,
      createdAt: 0,
      sortOrder: 9,
    },
    {
      id: LOCAL_CLEAN_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Local cleanup" }),
      description: intl.formatMessage({
        defaultMessage:
          "Fix speech, spelling and grammar on this computer without changing the wording.",
      }),
      promptTemplate: intl.formatMessage({
        defaultMessage:
          "Runs on this computer. Fixes speech, spelling and grammar but keeps your wording and does not rewrite sentences.",
      }),
      category: "local",
      isSystem: true,
      isLocalStyle: true,
      createdAt: 0,
      sortOrder: 10,
    },
    {
      id: LOCAL_CASUAL_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Local casual" }),
      description: intl.formatMessage({
        defaultMessage:
          "Clean up a message on this computer and keep it casual and short.",
      }),
      promptTemplate: intl.formatMessage({
        defaultMessage:
          "Runs on this computer. Cleans up the dictation and formats it as a casual chat message.",
      }),
      category: "local",
      isSystem: true,
      isLocalStyle: true,
      createdAt: 0,
      sortOrder: 11,
    },
    {
      id: LOCAL_PROFESSIONAL_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Local professional" }),
      description: intl.formatMessage({
        defaultMessage:
          "Clean up the dictation on this computer in a professional register.",
      }),
      promptTemplate: intl.formatMessage({
        defaultMessage:
          "Runs on this computer. Cleans up the dictation, expands contractions and rewrites casual wording in a professional register.",
      }),
      category: "local",
      isSystem: true,
      isLocalStyle: true,
      createdAt: 0,
      sortOrder: 12,
    },
    {
      id: LOCAL_CUSTOM_TONE_ID,
      name: intl.formatMessage({ defaultMessage: "Local custom" }),
      description: intl.formatMessage({
        defaultMessage:
          "Your own on-device style. Change its options in AI post processing settings.",
      }),
      promptTemplate: intl.formatMessage({
        defaultMessage:
          "Runs on this computer with the cleanup, register and format options you choose in AI post processing settings.",
      }),
      category: "local",
      isSystem: true,
      isLocalStyle: true,
      createdAt: 0,
      sortOrder: 13,
    },
    ...getDeprecatedSystemTones(),
  ];
};

const getDeprecatedSystemTones = (): Tone[] => {
  const intl = getIntl();

  return [
    {
      id: "light",
      name: intl.formatMessage({
        defaultMessage: "Light",
      }),
      promptTemplate: `
Make only surgical corrections that fix spelling, punctuation, or clear grammatical mistakes while keeping the speaker's sentences exactly as spoken.
Make the language vocal, clean, and free of filler while preserving the speaker's meaning. Remove filler words, false starts, repetitions, and disfluencies. Fix grammar and structure without embellishing, and preserve the speaker's tone exactly. Do not add notes or extra content. Always preserve meaningful input. Never return an empty result unless the input is truly empty.
Only apply light edits necessary for clarity and correctness.
        `,
      isSystem: true,
      createdAt: 0,
      sortOrder: 0,
      isDeprecated: true,
    },
    {
      id: "casual",
      name: intl.formatMessage({
        defaultMessage: "Casual",
      }),
      promptTemplate: `
The cleaned output should feel casual, vocal, and approachable—like a friendly conversation—while preserving the speaker's core message.
Make the language vocal, clean, and free of filler while preserving the speaker's meaning. Remove filler words, false starts, repetitions, and disfluencies. Fix grammar and structure without embellishing, and preserve the speaker's tone exactly. Do not add notes or extra content. Always preserve meaningful input. Never return an empty result unless the input is truly empty.
        `,
      isSystem: true,
      createdAt: 0,
      sortOrder: 1,
      isDeprecated: true,
    },
    {
      id: "formal",
      name: intl.formatMessage({
        defaultMessage: "Formal",
      }),
      promptTemplate: `
Deliver the result in a polished, formal register with precise grammar and professional language while keeping every idea from the speaker.
Make the language vocal, clean, and free of filler while preserving the speaker's meaning. Remove filler words, false starts, repetitions, and disfluencies. Fix grammar and structure without embellishing, and preserve the speaker's tone exactly. Do not add notes or extra content. Always preserve meaningful input. Never return an empty result unless the input is truly empty.
        `,
      isSystem: true,
      createdAt: 0,
      sortOrder: 2,
      isDeprecated: true,
    },
    {
      id: "business",
      name: intl.formatMessage({
        defaultMessage: "Business",
      }),
      promptTemplate: `
Return a concise, business-ready version that is direct, action-oriented, and focused on the key decisions or takeaways without losing meaning.
Make the language vocal, clean, and free of filler while preserving the speaker's meaning. Remove filler words, false starts, repetitions, and disfluencies. Fix grammar and structure without embellishing, and preserve the speaker's tone exactly. Do not add notes or extra content. Always preserve meaningful input. Never return an empty result unless the input is truly empty.
        `,
      isSystem: true,
      createdAt: 0,
      sortOrder: 3,
      isDeprecated: true,
    },
    {
      id: "punny",
      name: intl.formatMessage({
        defaultMessage: "Punny",
      }),
      promptTemplate: `
Inject clever puns and playful wordplay while keeping the original intent fully intact, and maintain the same level of polish as a clean transcript.
Make the language vocal, clean, and free of filler while preserving the speaker's meaning. Remove filler words, false starts, repetitions, and disfluencies. Fix grammar and structure without embellishing, and preserve the speaker's tone exactly. Do not add notes or extra content. Always preserve meaningful input. Never return an empty result unless the input is truly empty.
You must inject clever puns throughout the result.
        `,
      isSystem: true,
      createdAt: 0,
      sortOrder: 4,
      isDeprecated: true,
    },
    {
      id: "disabled",
      name: intl.formatMessage({
        defaultMessage: "Disabled",
      }),
      promptTemplate: "Do not apply any post-processing to the transcription.",
      isSystem: true,
      createdAt: 0,
      sortOrder: 5,
      shouldDisablePostProcessing: true,
      isDeprecated: true,
    },
  ];
};

export const getToneById = (
  state: AppState,
  id: Nullable<string>,
): Nullable<Tone> => {
  return getRec(state.toneById, id) ?? null;
};

/**
 * Whether a style runs on this machine. A synthesized local profile and a
 * built-in local style both promise that, so a take that captured one must not
 * reach a provider.
 */
export const isLocalStyleTone = (
  tone: Nullable<Pick<Tone, "localProfileId" | "isLocalStyle">>,
): boolean => Boolean(tone?.localProfileId) || tone?.isLocalStyle === true;

const toneKind = (tone: Nullable<Tone>): ToneSnapshot["kind"] => {
  if (tone === null) return "missing";
  return isLocalStyleTone(tone) ? "local" : "cloud";
};

/**
 * The tone's id and everything it named, captured at one instant. The profile
 * id and the cloud configuration are read here because neither can be
 * recovered later: a style can be rebound or replaced while a take is in
 * flight, and resolving either at finalization would style the words with a
 * choice the speaker never made.
 */
export const toneSnapshot = (
  state: AppState,
  id: Nullable<string>,
): ToneSnapshot => {
  const tone = getToneById(state, id);
  const kind = toneKind(tone);
  const localProfileId = tone?.localProfileId ?? null;
  return {
    id: id ?? null,
    kind,
    localProfileId,
    localProfile:
      kind === "local" && tone
        ? resolveLocalStyleProfileForTone(
            tone.id,
            state.settings.localStyleProfiles,
            localProfileId,
          )
        : null,
    cloudConfig: kind === "cloud" && tone ? toneToConfig(tone) : null,
    name: kind === "cloud" ? (tone?.name ?? null) : null,
  };
};

/**
 * Whether a tone can be opened in the prompt editor. A local profile is
 * synthesized from preferences and has no prompt or database row, so editing
 * it through the tone editor would write to nothing. It is edited in the local
 * profiles panel instead.
 */
export const isToneReadOnly = (
  tone: Pick<Tone, "isSystem" | "isGlobal" | "localProfileId">,
): boolean => Boolean(tone.isSystem || tone.isGlobal || tone.localProfileId);

const toneToConfig = (tone: Tone): ToneConfig => {
  if (tone.isTemplateTone) {
    return {
      kind: "template",
      promptTemplate: tone.promptTemplate,
      systemPromptTemplate: tone.systemPromptTemplate,
      category: tone.category,
      outputLength: tone.outputLength,
      exampleInputOutput: tone.exampleInputOutput,
    };
  }

  return {
    kind: "style",
    stylePrompt: tone.promptTemplate,
    category: tone.category,
    outputLength: tone.outputLength,
    exampleInputOutput: tone.exampleInputOutput,
  };
};

/** The style a dictation takes when the caller named none. */
const DEFAULT_TONE_ID = "default";

/**
 * The tone a request actually styles with. A request that names no tone takes
 * the default one, the same way `getToneConfig` reads it, while a tone that is
 * named and missing stays missing so a caller can report it rather than
 * silently styling with a different one.
 */
export const resolveEffectiveToneId = (id: Nullable<string>): string =>
  id ?? DEFAULT_TONE_ID;

export const getToneConfig = (
  state: AppState,
  id: Nullable<string>,
): ToneConfig | null => {
  // Only an unnamed request takes the default. A named tone that is missing
  // answers null, because styling with a different style than the one asked
  // for is a substitution the caller has to report rather than make.
  const tone = getToneById(state, id ?? DEFAULT_TONE_ID);
  return tone ? toneToConfig(tone) : null;
};

export const getActiveManualToneIds = (state: AppState): string[] => {
  const user = getMyUser(state);
  const toneIds = user?.activeToneIds ?? [];
  const validToneIds = toneIds.filter((id) => Boolean(getToneById(state, id)));
  return validToneIds.length > 0 ? validToneIds : [DEFAULT_TONE_ID];
};

export const getManuallySelectedToneId = (state: AppState): string => {
  const user = getMyUser(state);
  const toneId = user?.selectedToneId ?? null;
  const tone = getToneById(state, toneId);

  const activeIds = getActiveManualToneIds(state);
  if (tone && activeIds.includes(tone.id)) {
    return tone.id;
  }

  return activeIds.at(0) || DEFAULT_TONE_ID;
};

const toneGroupOrder = (tone: Tone): number => {
  if (tone.isSystem) return 2;
  if (tone.isGlobal) return 1;
  return 0;
};

export const getSortedToneIds = (state: AppState): string[] => {
  const usedToneIds = new Set([
    getMyUser(state)?.selectedToneId,
    getMyUserPreferences(state)?.activeToneId,
    ...getActiveManualToneIds(state),
    ...Object.values(state.appTargetById)
      .map((t) => t.toneId)
      .filter(Boolean),
  ]);

  const tones = Object.values(state.toneById);
  return [...tones]
    .filter((t) => !t.isDeprecated || usedToneIds.has(t.id))
    .sort(
      (left, right) =>
        toneGroupOrder(left) - toneGroupOrder(right) ||
        right.createdAt - left.createdAt,
    )
    .map((t) => t.id);
};

export const getToneIdToUse = (
  state: AppState,
  opts?: {
    currentAppToneId: Nullable<string>;
  },
): Nullable<string> => {
  const mode = getEffectiveStylingMode(state);
  if (mode === "manual") {
    return getManuallySelectedToneId(state);
  } else {
    return opts?.currentAppToneId ?? null;
  }
};

/**
 * The manual style the live selection names right now, captured with what it
 * named.
 *
 * The start seed and the stop snapshot both read this, and it reads the same
 * live selection the pill names, so the style on screen is the style a take
 * opens and closes with. Nothing may derive the recording's style from a second
 * source.
 */
export const snapshotLiveManualTone = (state: AppState): ToneSnapshot =>
  toneSnapshot(
    state,
    getToneIdToUse(state, {
      currentAppToneId: null,
    }),
  );

import { AudioLines, MessagesSquare, WandSparkles } from "lucide-react";

/**
 * The three jobs the models card reports, each with the glyph that names it.
 *
 * The card and the page that owns these settings show the same three subjects,
 * so they read the glyph from here rather than naming one each: two surfaces
 * answering "which model does this" with two different marks for the same job
 * is how a vocabulary stops being one.
 *
 * The choices are about the job, not the machine:
 *
 * - Transcription is speech turning into text, so it leads with `AudioLines`
 *   rather than a second microphone. The microphone already means "record me"
 *   on the Dictation page, and a row reporting which model *reads* a recording
 *   is not offering to make one. The line bars also survive the 22px lane:
 *   `Speech` and `Captions` are legible marks at that size, but a caption's
 *   rectangle reads as a media well, and a speaker profile reads as a
 *   voice — neither says text came out.
 * - Assistant mode is a conversation, so it leads with `MessagesSquare`: two
 *   overlapping bubbles rather than a robot. `Bot` names a machine, and this
 *   setting is about how the app talks back, not about which machine does it.
 *   The dashboard's Chats entry is `MessageSquare`, one bubble; the two marks
 *   stay in the same family and remain distinguishable.
 * - Post processing is text rewritten after the fact, so it keeps
 *   `WandSparkles`: the one glyph in the set that says "worked on afterwards"
 *   rather than "at the time".
 *
 * All three are drawn at `settingGlyphProps`, like every other settings glyph.
 */
export const TranscriptionJobGlyph = AudioLines;
export const PostProcessingJobGlyph = WandSparkles;
export const AssistantJobGlyph = MessagesSquare;

/**
 * The same three components, keyed by the job they name.
 *
 * A JSX element type has to be a PascalCase identifier, so the page renders the
 * named exports above rather than \`<MODEL_JOB_GLYPHS.assistant />\`; this record
 * is what the card and the vocabulary test iterate, and it is composed from the
 * very same bindings, so adding a fourth job cannot reach one and miss the
 * other.
 */
export const MODEL_JOB_GLYPHS = {
  transcription: TranscriptionJobGlyph,
  postProcessing: PostProcessingJobGlyph,
  assistant: AssistantJobGlyph,
} as const;

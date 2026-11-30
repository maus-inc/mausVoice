/**
 * The built-in tone ids. They live in their own module because the local style
 * profile map needs them, and importing `tone.utils.ts` from there created a
 * cycle through `user.utils.ts` that left the profile map keyed by undefined.
 */
export const POLISHED_TONE_ID = "default";
export const VERBATIM_TONE_ID = "verbatim";
export const EMAIL_TONE_ID = "email";
export const CHAT_TONE_ID = "chat";
export const FORMAL_TONE_ID = "formal";
export const PROMPT_TONE_ID = "prompt";
export const BULLETS_TONE_ID = "bullets";
export const CONCISE_TONE_ID = "concise";
export const NOTES_TONE_ID = "notes";

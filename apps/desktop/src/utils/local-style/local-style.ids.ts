/**
 * Local profiles are synthesized into the tone list so the existing style
 * picker can select them. The prefix keeps their ids from colliding with a
 * cloud tone id and lets the engine tell them apart.
 */
export const LOCAL_PROFILE_TONE_PREFIX = "local:";

export const localProfileToneId = (profileId: string): string =>
  `${LOCAL_PROFILE_TONE_PREFIX}${profileId}`;

export const parseLocalProfileToneId = (
  toneId: string | null | undefined,
): string | null => {
  if (!toneId?.startsWith(LOCAL_PROFILE_TONE_PREFIX)) return null;
  const id = toneId.slice(LOCAL_PROFILE_TONE_PREFIX.length);
  return id.length > 0 ? id : null;
};

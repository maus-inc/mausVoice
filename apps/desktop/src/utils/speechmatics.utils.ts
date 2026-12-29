const SUPPORTED_LANGUAGE_ALIASES: Record<string, string> = {
  zh: "cmn",
};

/** Map the app's language tags to Speechmatics' ISO-639 language codes. */
export const toSpeechmaticsLanguageCode = (
  language: string,
  options: { allowAutomatic?: boolean } = {},
): string | null => {
  const normalized = language.trim().toLowerCase();
  if (!normalized || normalized === "auto") {
    return options.allowAutomatic ? "auto" : null;
  }
  const baseCode = normalized.split("-")[0] ?? "";
  if (!/^[a-z]{2,3}$/.test(baseCode)) return null;
  return SUPPORTED_LANGUAGE_ALIASES[baseCode] ?? baseCode;
};

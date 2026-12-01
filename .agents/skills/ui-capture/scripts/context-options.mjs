// Browser-context options that a storyboard can set. Kept out of capture.mjs,
// which runs its capture on import and so cannot be unit-tested.

// The app picks its UI language from navigator.languages. A storyboard's `locale`
// has to be a real BCP-47 tag: an invalid one would make the browser fall back to
// its default language and record the wrong screen without any error.
export const localeOption = (board) => {
  if (board.locale === undefined) return {};
  if (typeof board.locale !== "string") {
    throw new TypeError(`storyboard locale must be a string, got ${typeof board.locale}`);
  }
  let canonical;
  try {
    [canonical] = Intl.getCanonicalLocales(board.locale);
  } catch {
    canonical = undefined;
  }
  if (canonical === undefined) {
    throw new RangeError(`storyboard locale "${board.locale}" is not a BCP-47 language tag`);
  }
  return { locale: canonical };
};

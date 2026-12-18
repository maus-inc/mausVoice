/**
 * The character at `index`, read as a full code point, with its UTF-16 width.
 * `charAt` returns one unit, so a letter outside the basic plane reads as half a
 * surrogate and every `\p{L}` test rejects it.
 */
export const pointAt = (
  text: string,
  index: number,
): { char: string; width: number } => {
  const code = text.codePointAt(index);
  if (code === undefined) return { char: "", width: 1 };
  return { char: String.fromCodePoint(code), width: code > 0xffff ? 2 : 1 };
};

/** The character that ends at `index`, with the index it starts at. */
export const pointBefore = (
  text: string,
  index: number,
): { char: string; start: number } => {
  const low = text.charCodeAt(index - 1);
  const high = index >= 2 ? text.charCodeAt(index - 2) : 0;
  if (low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff) {
    return { char: text.slice(index - 2, index), start: index - 2 };
  }
  return { char: text.charAt(index - 1), start: index - 1 };
};

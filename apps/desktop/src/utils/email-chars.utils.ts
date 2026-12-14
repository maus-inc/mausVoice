const ATEXT_SOURCE =
  String.raw`\p{L}\p{N}\p{M}!#$%&'*+/=?^_` + "`" + String.raw`{|}~-`;

/**
 * The RFC 5322 `atext` set plus the dot, as a character-class source. A local
 * part is a dot-atom: a run of these characters that does not start or end on a
 * dot and holds no two dots in a row. The protected-span scanner and the
 * spoken-form pass both read addresses, so both build their alphabet here
 * rather than drifting apart on the next address that carries a sign.
 */
export const EMAIL_LOCAL_CHARS_SOURCE = `.${ATEXT_SOURCE}`;

export const EMAIL_LOCAL_CHAR = new RegExp(
  `[${EMAIL_LOCAL_CHARS_SOURCE}]`,
  "u",
);

/** A local part opens on any `atext` character; a leading dot stays outside. */
export const EMAIL_LOCAL_START_CHAR = new RegExp(`[${ATEXT_SOURCE}]`, "u");

import type { Platform } from "./platform.utils";

/**
 * Presentation order for the keys of one shortcut.
 *
 * The stored combo keeps whatever order the user pressed the keys in. This
 * derives the order to draw and announce them in, and never touches the
 * stored array. The same combination therefore reads the same way whichever
 * sequence produced it.
 */

type ModifierKind = "meta" | "control" | "alt" | "shift" | "function";

const modifierKindOf = (key: string): ModifierKind | null => {
  const lower = key.toLowerCase();
  if (lower.startsWith("meta")) return "meta";
  if (lower.startsWith("control")) return "control";
  if (lower.startsWith("alt") || lower.startsWith("option")) return "alt";
  if (lower.startsWith("shift")) return "shift";
  if (lower.startsWith("function")) return "function";
  return null;
};

/**
 * Modifier hierarchy per platform.
 *
 * macOS follows the order Apple uses in its own shortcut documentation and
 * menus (Control, Option, Shift, Command, Function), so Command reads last.
 * Windows and Linux lead with the logo/Super key, then Control, Alt, Shift,
 * Function, which is how each platform writes its own combinations
 * ("Win+Shift+S", "Ctrl+Alt+T").
 */
const MODIFIER_ORDER: Record<Exclude<Platform, "unknown">, ModifierKind[]> = {
  macos: ["control", "alt", "shift", "meta", "function"],
  windows: ["meta", "control", "alt", "shift", "function"],
  linux: ["meta", "control", "alt", "shift", "function"],
};

const NON_MODIFIER_RANK = 5;

const modifierRank = (key: string, platform: Platform): number | null => {
  const kind = modifierKindOf(key);
  if (kind === null) return null;
  const order = MODIFIER_ORDER[platform === "unknown" ? "windows" : platform];
  return order.indexOf(kind);
};

const SIDE_SUFFIX = /(Left|Right)$/i;

/** Left before Right, and a side-less modifier after both, so ties stay stable. */
const sideRank = (key: string): number => {
  const side = SIDE_SUFFIX.exec(key)?.[1]?.toLowerCase();
  if (side === "left") return 0;
  if (side === "right") return 1;
  return 2;
};

const compareKeys = (
  left: string,
  right: string,
  platform: Platform,
): number => {
  const leftRank = modifierRank(left, platform);
  const rightRank = modifierRank(right, platform);
  const leftGroup = leftRank ?? NON_MODIFIER_RANK;
  const rightGroup = rightRank ?? NON_MODIFIER_RANK;
  if (leftGroup !== rightGroup) return leftGroup - rightGroup;

  if (leftRank !== null && rightRank !== null) {
    const side = sideRank(left) - sideRank(right);
    if (side !== 0) return side;
  }

  // Physical key codes give ordinary keys, and two modifiers of the same kind,
  // a total order that does not depend on the locale or the capture sequence.
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

export const orderShortcutKeysForDisplay = (
  keys: readonly string[],
  platform: Platform,
): string[] =>
  [...keys].sort((left, right) => compareKeys(left, right, platform));

import { darkInk, highlight, ink, surfaces, text } from "./palette";

export type SchemePaint = {
  readonly name: string;
  readonly light: string;
  readonly dark: string;
};

/**
 * Semantic paints whose two schemes draw from different palette roles, so
 * neither value can be a single palette variable.
 *
 * Each one is emitted per scheme and registered as a `<color>`, which is what
 * lets a scheme flip fade it. A component that instead writes the two values
 * as a ternary or inside `applyStyles("dark")` swaps in one frame, and that
 * swap is the whole reason a theme change still reads as abrupt on a surface
 * the palette variables do not reach.
 *
 * Every value must be a literal colour. `@property` rejects an `initial-value`
 * that is not computationally independent, and a `color-mix()` or `var()`
 * expression is not, so the rule is dropped in silence and the paint snaps. A
 * test holds this list to literal colours for that reason.
 */
export const schemePaintVariables: readonly SchemePaint[] = [
  // The glyph on a selected conversation row. Light sits on the solid ink pill
  // and dark on the elevated row, so the two schemes pull from different roles.
  {
    name: "--app-selected-row-fg",
    light: surfaces.light.level1,
    dark: text.dark.primary,
  },
  // Unplayed waveform bars: the same ink at a different weight per scheme.
  {
    name: "--app-waveform-bar",
    light: ink(0.5),
    dark: highlight(0.38),
  },
  // The tooltip arrow's contact shadow. The arrow sits on a light bubble in one
  // scheme and a charcoal bubble in the other, so the cast ink differs.
  {
    name: "--app-tooltip-arrow-shadow",
    light: ink(0.06),
    dark: darkInk(0.35),
  },
];

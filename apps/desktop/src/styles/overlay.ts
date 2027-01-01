/**
 * The overlay corner ladder, as CSS lengths.
 *
 * `apps/desktop/DESIGN.md` names the six rungs (7 / 10 / 12 / 14 / 28 / 999) and
 * `theme.shape.borderRadius` holds the main one, 14. The two tightest rungs, a
 * menu paper and a tooltip, had been written as bare literals in two different
 * files and could drift from the ladder without anyone noticing.
 *
 * They live here rather than inline for the usual reason, plus one specific to
 * this app: MUI multiplies a *numeric* `borderRadius` in the `sx` path by the
 * shape scale, so a value chosen as a length has to be a string from the start.
 * Writing the ladder in one module makes that a property of the rung rather than
 * something each call site has to remember.
 *
 * The large chrome dialogs are not here: they are `theme.shape.borderRadius * 2`
 * (28), computed from the token so they follow it wherever it moves.
 */
export const OVERLAY_RADIUS = {
  /** Chips and keycaps. */
  chip: "7px",
  /** Tooltips and value bubbles: the smallest floating surface. */
  tooltip: "10px",
  /** Menu papers, tighter than a card so a dense list does not read as floating. */
  menu: "12px",
  /** Pills: a radius past half the height, so any height stays a capsule. */
  pill: "999px",
} as const;

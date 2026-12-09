# Stageshow rehearsal: voice activation, turn-on step

Mode: Illustrated (the attached recording is judged by a viewer). Product UI in `apps/desktop` was judged in Product mode, see the PR body.

Gold copied: `examples/form-error` (validation with a Collapse callout and a settled button). Copied structure: a 560 by 400 stage, a full-bleed window, `Text` with an explicit size, `Collapse` drop reveal for the callout, a fixed-width toggle.

Changed from the gold: content (the dictation settings turn-on step), the failure path (the product's real state in the browser preview), and the dialog framing.

Gate: `node scripts/film.mjs "<preview>/?capture=voice-activation-enable" --select '#example' --gate` run from a `/tmp` copy. Last run (final): `rehearsal passed`, with no layout or target faults. The film reported `inconclusive` because 14 sampling gaps exceeded 27 ms on this sandbox's CPU; motion in those gaps was not judged. The contact sheet was read frame by frame.

Faults found by the first gate run and fixed:
- Unsized text (16 px baseline): sized to 13, 12 and 15 px.
- Framing: the window floated with 24 px air on four sides. Now the window fills the stage.
- Spill: the toggle ran 43 px past its row. Now the toggle is `flex: none` and the label column shrinks.
- Clipped and uneven callout text: now `Text wrap`.
- Pop-in: the callout now enters through `Collapse reveal="drop"`.
- Missing target: a `Done` target was added for the cursor.
- Empty lower third: the card now fills the window. A second gate run found the card 43 px over its box, which moved the Done button. Spacing was tightened until the layout and Done-position lines cleared.

Frames looked at: the whole contact sheet (36 frames at 500 ms). The switch turns on, the callout drops in, the cursor lands on Done. The lower-third empty band seen in the first contact sheet is fixed; the final sheet was read frame by frame. Open for a fresh-eye review by a person.

Not checked: 390 px compact width, dark theme, and reduced motion.

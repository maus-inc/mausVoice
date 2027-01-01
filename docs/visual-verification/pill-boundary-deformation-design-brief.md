# Design brief: the pill boundary deformation control

Status: this brief was written before the code changes. The section "What is wrong
today" records the page as it was measured then.

Per-instruction status at the head of this PR:

- 1 (copy): partly done. The label is "Give way at window edges"
  (`apps/desktop/src/i18n/locales/en.json`), not the wording this brief recommends.
  The helper text is 81 characters, under the 90 target. The failure toast was
  reworded to name the window edge setting. Not checked on screen.
- 2 (glyph): done. `FoldHorizontal` is used once in the settings folder, on this row.
  It is not one of the glyphs this brief named, so the choice is recorded here.
- 3 (placement): not done. The row keeps its original position in the card.
- 4 (state picture): present as `PillEdgePicture`. Not verified against the
  32px row height or on screen in both schemes.
- 5 (the card's other four rows): not done.
- 6 (states, focus, contrast): partly verified. Focus was checked on the settings row
  in the preview (see the pull request evidence). Helper-text contrast was computed from
  the palette constants (`apps/desktop/src/styles/palette.ts`) with the WCAG relative
  luminance formula: secondary text is 4.75 to 5.42:1 on the light surfaces and 6.12 to
  7.35:1 on the dark surfaces, all above 4.5:1. The light-scheme check is also asserted in
  `palette.test.ts`. Disabled text is below 4.5:1 in both schemes, which is allowed for
  disabled controls and is not used by this row. Not verified on screen: no browser is
  available in the capture environment.
- 7 (proof): not done. No still is committed for the Appearance page.

Scope decision: issue #428's acceptance criteria cover the pill behaviour and do not
include the settings card rework, and the issue asks for a focused change. Instructions
3 and 5, and the settings-card parts of 6 and 7, are outside this pull request. They
would need their own issue or a follow-up branch. This pull request does not claim them.
The pill control this pull request changes keeps the checks that apply to it from
instructions 6 and 7: default, hover, focus-visible, active, disabled and loading where
relevant, and either a recording for moving changes or a disclosed real-surface
inspection when capture cannot run.

Instructions for reworking every UI surface this PR touches. Written before the
code changes. Each instruction names the rule it satisfies so a reviewer can
check the work against the suite rather than against taste.

Mode: **Operate**. The person is in Settings, mid-task, looking for one control.
Scanability, consistency and native expectation outrank expression. Dials:
**ENERGY 1, RHYTHM 1, MOTION 1** (hover and press transitions only, 120 to
180ms ease-out). A settings row is not a place to spend a moment of surprise.

Reference draws, gathered from shipped product UI rather than a mood board:

- Linear's settings and command surfaces: one 1px hairline per boundary, a
  four step grey ladder, and no shadow where a border will do. Hierarchy comes
  from the ladder, not from depth.
- Vercel's Geist interface: labels that name the ON state, helper text that
  answers the doubt the toggle creates, and hairlines drawn as 1px rings.
- Raycast's preference rows: the row is the control's container, the glyph lane
  is fixed width, and nothing decorative competes with the label.

Both suites agree on the mechanism, so the instructions below are not a choice
between them: the label states what the control does, the helper text answers
the doubt, and the row asserts nothing it cannot prove.

## Alternatives weighed

The deformation is a new interaction with no shipped precedent in this app, so three
candidates were built or prototyped before one was kept. Each row names the option,
the reason it lost, and the evidence that the kept option behaves as claimed.

| Option | Why it was not kept | Evidence for the shipped choice |
| --- | --- | --- |
| Window edge only | An exposed monitor edge is measured as pressure, not as depth crossed, so the dent never fires against a screen edge however hard the drag pushes into it | `docs/decisions/a-boundary-owns-the-axis-it-presses-hardest.md`, section Context |
| Blend both contacts into one weighted average | Two influence systems on one silhouette, which is the incoherence the brief warns against. A maximised window at the bottom of the screen halves both dents and neither reads | `compose_contact` in `packages/rust_pill_shared/src/boundary.rs` |
| Per-axis winner, deeper wins, an exact tie keeps the window (shipped) | Kept | `the_deeper_boundary_owns_the_axis_and_the_two_never_sum` in `packages/rust_pill_shared/src/boundary.rs` asserts the winner, the tie rule and that composed depth never exceeds one contact |

## What is wrong today

Measured on the built page (`#/dashboard/settings/appearance`, light scheme),
not inferred from the source.

1. **The label describes the mechanism, not the outcome.** "Deform at window
   edges" is jargon. Nothing in it tells a person what they will see. It also
   describes a body of work rather than a behaviour, so the row reads like a
   developer setting.
2. **The description carries four ideas in two sentences.** What the pill does,
   when it does it, what turning it off preserves, and an apology about drag and
   click. Four ideas in a helper line is three too many (one idea per string).
   The drag sentence also answers a doubt nobody has at that point, and it says
   the wrong thing: turning this off does not make the pill easier to drag, it
   makes it rigid. Telling someone a control does not affect something they were
   not worried about reads as reassurance from a support page.
3. **The glyph repeats.** `AppWindow` already leads "Dictation pill visibility"
   three rows above. Two identical marks in one card, meaning two different
   things, is the cheapest way to make a settings card look assembled rather
   than drawn.
4. **The row's place in the card is arbitrary.** It sits between the loading
   indicator and "Reset pill position", so the card reads: where the pill
   appears, where it points, how it loads, how it reacts at an edge, where it
   goes when reset. Three of those five are about position, and the new row
   splits them.
5. **A paragraph is doing the work of a picture.** Five indicator options in the
   row above are explained by a 55-word paragraph. The control this PR adds has
   a visible effect that no sentence on the page demonstrates, and a person
   turning it off cannot see what they lost until they meet a window edge.

## Instructions

Each one is a small, separately committable change with its own screenshot.

### 1. Copy: name the outcome, state the state

- Label reads as the thing that happens when the toggle is on. Two or three
  words, sentence case, no period, no mechanism: **"React at window edges"**.
  "React" is what a person sees (the pill gives way); "deform" is what the code
  does. Quote the user's own word for the shape only if it is plainer.
- Helper text is **one sentence, one idea**, and it answers the one doubt the
  toggle creates: what happens if I turn it off. Keep the reassurance that
  nothing else changes only if it is true and short. Target under 90 characters,
  which today's runs past at 173.
- No em dashes, no semicolons joining two claims, no buzzwords, no second
  sentence explaining the first.
- The failure toast is user facing copy too. It currently reads "Failed to save
  pill boundary deformation preference. Please try again.", which names the
  internal feature name. Rewrite it to the control's own words.

### 2. Glyph: one mark, one meaning

- Replace `AppWindow` with a glyph that means "gives way at an edge" and appears
  nowhere else in the settings surface. `Minimize2` (a corner folding in) or
  `ChevronsLeftRight` read as motion at a boundary; `AppWindow` reads as the
  window itself, which is a different setting.
- Keep it in the one lucide family at `settingGlyphProps` (stroke 1.9, 22px),
  with no tile behind it and no colour of its own. The lane stays
  `leadingGlyphSx`.
- Grep the whole settings folder before choosing: the glyph must be unique to
  this row. Add the check to the existing icon coverage test rather than
  trusting a habit.

### 3. Placement: group by what the person is looking for

- The card's rows group by question, not by the order the features were built.
  Three rows answer "where is the pill and where does it point": visibility,
  position gesture, reset position. Two answer "how does the pill behave while
  it works": loading indicator, reaction at edges.
- Move the row so the position group stays contiguous, and the behaviour group
  sits together. Read the result top to bottom as a person would, then commit.

### 4. The row must show what the sentence cannot

- A sentence cannot show a squeeze. Give the row a small, still, honest state
  picture: the pill's silhouette at rest beside the same pill meeting a window
  edge, drawn as two crisp vector shapes in the palette's own ink at
  `text.secondary`, aligned to the glyph lane's width.
- This is geometry, not illustration: two rounded rectangles, one slightly
  narrower and taller where it meets a 1px hairline that stands for the window
  edge. No gradients, no shading, no perspective, no sketch styling.
- Static. The row does not animate, does not loop, and does not respond to the
  pointer. The control changes a future event, so the picture shows the two
  states side by side rather than playing them.
- It must survive both schemes and forced colours, which means contrast comes
  from the palette tokens rather than from a literal ink.
- If the picture cannot be made honest at row height (32px), a screenshot from
  the real pill is the fallback: it is the actual subject, which is what the
  design document already prefers for the live tip's header. A drawn shape that
  is wrong is worse than no picture at all.

### 5. The card's other four rows: finish what is there

The rework does not stop at the new row, because the user's complaint is the
card. Each of these is its own small commit with its own screenshot.

- **Pill loading indicator**: five options explained by a 55-word paragraph.
  Move the explanation into the control as a preview: the segmented choice
  should show the motion it selects, the way the pill will show it. If that is
  too large for a row, cut the paragraph to the one sentence that distinguishes
  the options and let the picker's own names carry the rest.
- **Dictation pill visibility**: the segmented control and the paragraph
  disagree in voice. The paragraph is a list of three definitions written as
  prose. Make the control's three labels carry their definitions as
  descriptions, or accept the prose and delete the repetition.
- **Show pill position with modifier double-tap**: "modifier" is a keyboard
  concept spelled out in a label. The row is about pointing at the pill.
- **Reset pill position**: "This does not move it now" is a good, honest doubt
  answer. Keep that voice as the model for the whole card.

### 6. States, focus, and the parts nobody draws

- The toggle needs the same six states the rest of the app has: default, hover,
  focus visible, pressed, disabled, and saving. Saving is real here: the value
  round trips to the database, so a failure must be visible at the row and not
  only in a toast.
- Focus ring is 2px at offset 2, or the 2px border swap on outlined controls,
  in both schemes. No `outline: none` without a replacement.
- Every pairing is computed, not eyeballed: helper text at least 4.5:1, the
  3:1 floor for the control's own boundary and its on-state track.

### 7. How the work is proven

- A still per surface, captured from `#/dashboard/settings/appearance` in both
  schemes, pinned in a commit and embedded by raw URL, then removed in the next
  commit, per section 4 of `docs/visual-verification/README.md`. Do not add
  per-PR stills under `docs/visual-verification/`.
- One recording for the toggle itself, because the state changes over time, from
  the ui-capture skill. A still in place of the recording is not evidence.
- The Stageshow report names the mode, the rule ids and the frames looked at.
- The Delivery Gate report in the PR body is PASS/FAIL per rule, and a FAIL is
  not softened into a PASS by prose.

# The off state says styling still runs, and no control claims styling is gone

Date: 2026-11-29
Status: accepted and implemented

## Context

With AI post-processing off, the processing path still runs a deterministic
transform for eight built-in styles. Only the explanation knew that, and it lived
in one place: a sentence inside the AI post-processing dialog. Every other
surface told a different story.

- The styles page disabled both style pickers and put a tooltip on them saying
  "Post-processing must be enabled to use writing styles." That sentence was
  false for eight of the styles, and it was the only thing a user saw when they
  hovered the greyed-out control.
- The AI and models page reported the setting with no more than a row, so the
  page that owns "is styling on" answered with a word that reads as "no".
- The menu in those pickers listed custom styles and built-in styles together,
  with nothing to say which half could run locally.
- The Fast styling for short dictations switch stayed visible while
  post-processing was off. It decides whether a short dictation skips the
  provider call, and off is the state in which there is no provider call, so the
  switch offered a choice it could not change. Meanwhile the local styling ran
  regardless of its position, which is the opposite of what a visible switch
  implies.

The set of styles that run locally comes from `canApplyFastStyle`, which is deliberately
narrow: it knows the eight built-in tone ids and nothing else, because a custom
tone's free-form prompt cannot be honoured without a model. A separate constant,
`isStyleSelectionAvailable`, had been pinned to `true` for the same reason, but
the surfaces had not been updated to match it.

## Decision

- One component, `LocalStylingNotice`, states the off state in a heading and one
  sentence: built-in styles still run on this device with no network call, and
  custom styles need AI. Three surfaces render it (the AI and models page, the
  AI post-processing dialog, and the Writing Styles header in both styling
  modes), so they cannot drift.
- The sentence names no individual styles. An earlier draft listed all eight by
  name, read from the store through `canApplyFastStyle`, and it was rejected on
  reading it in the product: eight names is a paragraph, it reads as a promise
  that Email or Notes will come out as a provider would write them, and the list
  has to be translated and kept in picker order forever. The docs name the eight
  for anyone who wants the detail; the UI says the thing the user needs, which is
  that styling did not stop.
- `toneNeedsLlm` is the complement, reading `shouldDisablePostProcessing` too:
  Verbatim asks for no processing at all, so it needs no provider and is not
  labelled. The style menus use it to add "Needs AI" under a custom or
  organization style while the off state is active. The options stay
  selectable: a style is a stored preference that applies again the moment
  post-processing is turned back on, and disabling the option would have hidden
  the one place where editing or creating a style begins.
- The pickers stop being disabled. Styles still run, so the control works.
- The Fast styling switch moves into `useSettingsAvailability` as
  `fast_styling_for_short_dictations`, which is what search and `?setting=` deep
  links already read. Hiding it in the render only would have left it findable
  by search and by link while the page refused to draw it.
- `PostProcessingDisabledTooltip` is deleted rather than reworded. Every one of
  its call sites either passes a constant `true` or a condition that is no longer
  true; keeping a component whose copy had to be rewritten at all three call
  sites would have preserved the duplication that produced the wrong sentence.

## Rejected alternatives

- **Rewording the tooltip.** The claim was wrong, but the tooltip was also the
  only explanation: a tooltip is not a place to teach a fallback, and it is
  unreachable by keyboard and touch.
- **A new settings row** for the fallback. A row promises a control, and there is
  nothing to control. It would also have needed a registry entry, search aliases,
  nine translations and an icon to say "this happens anyway".
- **Disabling the picker with the correct copy.** A disabled control that in fact
  applies the style is still a lie, and it costs the ability to choose a style
  for later.
- **Deriving the notice from `isPostProcessingEnabled`.** That predicate also
  answers no for a mode that is on but has no usable provider. That state is a
  setup problem and the app should keep showing the provider controls.
- **Fixing the processing path to style custom tones locally.** Out of scope: a
  free-form prompt is not a rule a deterministic transform can execute. That is
  the offline styling engine question, tracked separately.

## Consequences

Easy: the notice is two short blocks with no data behind it, so it cannot
disagree with the tone list, and adding a ninth local transform touches only
`canApplyFastStyle` and the docs. The switch's absence is enforced by the same
snapshot that search reads.

Hard: the notice only exists while post-processing is off, so a user who reads
past it once has no permanent marker on the styles page. The style menus carry
the label for as long as the state lasts, which is the closest thing to a durable
marker without a new row.

## Verification

- `post-processing.utils.test.ts` pins the two derivations: all eight built-in
  ids are local, Verbatim is local without a transform, and a custom id needs a
  provider.
- `settings-availability.test.tsx` pins the switch to the mode, and
  `post-processing.utils.test.ts` pins the mode predicate apart from
  "provider not usable".
- `AiModelsSettingsPage.test.tsx` renders both states and asserts the note
  appears and the switch does not, then the reverse.
- `LocalStylingNotice.test.tsx` pins the two-block shape, the absence of style
  names, and a German locale reading the sentence from its catalog.
- `ToneSelect.test.tsx` covers the "Needs AI" label in both states;
  `app-styling-off-state.test.tsx` covers both pickers staying usable, the
  per-app row still disabling for a missing target, and the manual list carrying
  the note.

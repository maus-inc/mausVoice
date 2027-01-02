# Local model catalogue (`local-model-catalogue`)

- Status: **recreated**. The real header, row, scale and progress ring driven by fixtures. `LocalModelManager` reads the store and the sidecar, so it cannot mount in the preview, and the pieces it composes are the pieces a reviewer needs.
- Source of truth: `apps/desktop/src/components/settings/local-models/LocalModelManager.tsx`, `ModelCatalogueHeader.tsx`, `ModelRow.tsx`, `ModelScale.tsx`, `ModelProgressRing.tsx`, `ModelMarks.tsx`, `model-catalogue.ts`.
- Used in: `apps/desktop/src/components/settings/AITranscriptionConfiguration.tsx` (settings and onboarding), `apps/desktop/src/components/onboarding/ChooseTranscriptionForm.tsx`.

## Purpose

One searchable list of every local transcription model. Each row states what the model is, what it runs on, how it ranks for speed and accuracy, how large it is, and the one action that applies in its current state, so a person picks a model without leaving the dialog.

## Visual tokens

| Element             | Value                                                                                                                                                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dialog width        | 795 px paper with a 40 px content inset and its 1 px border, so the row is the board's 713                                                                                                                                                                                              |
| Heading             | `h5` "Models", 600 weight, search field 258 px to its right                                                                                                                                                                                                                             |
| Device row          | `caption` facts (RAM, cores, GPU) plus the device chip and the "10 models" count                                                                                                                                                                                                        |
| Row radius          | `ROW_RADIUS: 21`, the board's own curve on its 59 px row; 62 px tall, 1 px border                                                                                                                                                                                                       |
| Row gap             | 8 px                                                                                                                                                                                                                                                                                    |
| Row padding         | 14 px left and 15 px right plus the 1 px border; 8 px vertical                                                                                                                                                                                                                          |
| Identity mark       | 28 px family mark inset 15, 15 px before the name, which starts at 58                                                                                                                                                                                                                   |
| Identity            | name 18 px 600, purpose line 13 px                                                                                                                                                                                                                                                      |
| Comparative columns | 204 px: two 96 px columns 12 px apart, each carrying a 36 px six-step bar of 4.5 x 10 px steps centred under its label. The labels "Speed" and "Accuracy" are drawn once above the list, hidden from assistive technology, because each row already speaks its value with the same word |
| Control column      | 169 px minimum: 85 px size slot, 9 px gap, 75 px action slot holding a 75 x 30 pill, the last pill ending 16 px from the row edge. The column grows with a longer state word, up to a 132 px slot, and the name column gives up the difference                                          |
| Pill actions        | `borderRadius: 999`, 12.5 px 600 label, 30 px tall, filled for the state's one action                                                                                                                                                                                                   |

The identity, comparative and control columns keep fixed widths so a size, a bar and a button sit at the same x on every row, and a row with no action yet reserves the pill's 75 px so the columns do not shift while the sidecar reports. The control column is a minimum rather than a maximum: a translated state word longer than the 85 px slot, German's "Wird heruntergeladen..." at 129 px being the longest, widens the column so the pill keeps its 75 px, and the name column gives up that width instead. The labels sit once above the rows rather than in every row, one row gap above the first one, so a longer translation grows a label cell, never a row, and the column is sized to the longest label the shipped locales need. A filtered list with no rows draws no labels, so the empty state never carries a legend for rows that are not there. Below 660 px the row drops the comparison track rather than reserving an empty one, because a reserved track bounded the name at zero and left a narrow row with a mark, a size and an action and no model name. The name wraps to three lines with the badges below it and steps from 18 px to 16 px, so six Whisper sizes and SenseVoice stay whole in a 90 px column, and the count moves to a line of its own under the machine facts.

## Motion

Rows fade their fill on hover through `cssTransition("background-color")`, and the selected outline snaps rather than animating. The progress ring draws its arc from `strokeDasharray` and never moves: an unreported fraction draws an empty track, and the pill beside it writes the reading.

## States

| State            | Identity                                                     | Control                                                     |
| ---------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| not installed    | name, description, acceleration · runtime · languages        | size with the download glyph, Download                      |
| downloading      | status "Downloading...", bytes in place of the facts         | ring with percent, Pause, Cancel                            |
| paused           | status "Paused" in warning ink, bytes                        | ring in warning ink, Resume, Cancel                         |
| verifying        | status "Verifying", facts                                    | no control while the check runs                             |
| ready, selected  | check after the name, outline on the row                     | state "Downloaded" in the size slot, Delete                 |
| ready, installed | state "Downloaded" in the size slot                          | Delete                                                      |
| unchecked        | state "Unchecked" in the size slot                           | Delete                                                      |
| download failed  | status "Failed" in error ink, inline Details                 | size, Retry                                                 |
| check failed     | fit warning after the name, failure sentence, inline Details | size, Delete, or Download again when the runtime is present |
| empty search     | "No models match" with a Clear search action                 | None                                                        |

A row is a button only when the model can become active. Its download, pause, resume, cancel and delete actions are siblings of that button, so using them never selects the model.

## Accessibility

The select control is a native `button` labelled "Use {model}". Icon-only marks are `aria-hidden`. Each comparative column is `role="img"` labelled "{label}: {value} of 6. {description}", and the description says the ranking is not a benchmark. The progress ring is decoration and `aria-hidden`. The transfer pill around it is a `button` whose accessible name carries the model, the state and the reported percentage, so a screen reader reads the same number the ring draws, and the row's live region announces each change. Every row action carries an accessible name that includes the model. Failure detail opens from a button with `aria-expanded` and `aria-controls`.

## Live-spec mapping

Row radius is a local constant because it is the board's 21, wider than the shared theme's 14, and the row gap is patch-only because it comes from the list's stack. The dialog width and every column width are local to this surface, so the row lands on the board's own measurements. The six scale steps are patch-only by design: the ranking comes from each model's documented strengths, so the scale is documentation rather than a measurement.

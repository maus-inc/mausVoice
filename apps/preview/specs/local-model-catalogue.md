# Local model catalogue (`local-model-catalogue`)

- Status: **recreated**. The real `LocalModelManager`, header, row, scale and progress ring, bound to a preview store.
- Source of truth: `apps/desktop/src/components/settings/local-models/LocalModelManager.tsx`, `ModelCatalogueHeader.tsx`, `ModelRow.tsx`, `ModelScale.tsx`, `ModelProgressRing.tsx`, `ModelMarks.tsx`, `model-catalogue.ts`.
- Used in: `apps/desktop/src/components/settings/AITranscriptionConfiguration.tsx` (settings and onboarding), `apps/desktop/src/components/onboarding/ChooseTranscriptionForm.tsx`.

## Purpose

One searchable list of every local transcription model. Each row states what the model is, what it runs on, how it ranks for speed and accuracy, how large it is, and the one action that applies in its current state, so a person picks a model without leaving the dialog.

## Visual tokens

Measured from the design board at 712 px row width. The shipped row is 714 px at the 860 px dialog, so every column below lands within 2 px of the board.

| Element             | Value                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Dialog width        | 860 px paper, 40 px content padding, 38 px list inset                                                                              |
| Heading             | `h5` "Models", 600 weight, search field 300 px to its right                                                                        |
| Device row          | `caption` facts (RAM, cores, GPU) plus the device chip and the "Available models" count                                            |
| Row radius          | `borderRadius: 999`, 58 px tall, 1 px border                                                                                       |
| Row gap             | 7 px                                                                                                                               |
| Row padding         | 15 px horizontal, 8 px vertical                                                                                                    |
| Identity mark       | 26 px family mark, 9 px before the name (Whisper swirl, NVIDIA eye, Qwen mark)                                                     |
| Identity            | name 19 px 600, description `caption`                                                                                              |
| Comparative columns | 197 px: "Speed" label 34 px right-aligned, 9 px gap, 34 px six-step bar, 19 px, then a 58 px "Accuracy" label with its gap and bar |
| Control column      | 140 px fixed: 58 px size slot, 8 px gap, 74 px action pill                                                                         |
| Pill actions        | `borderRadius: 999`, 12.5 px 600 label, 28 px tall, contained for the primary action                                               |

The identity, comparative and control columns keep fixed widths so a size, a bar and a button sit at the same x on every row, and a row with no action yet reserves the pill's 74 px so the columns do not shift while the sidecar reports. Labels are right-aligned inside their slots, so a longer translation grows leftwards and the bars stay put. The comparative columns are hidden by a container query below 660 px, which is what keeps a narrow onboarding card readable.

## Motion

Rows crossfade their border on selection through `cssTransition`. The progress ring draws its arc from `strokeDasharray` and spins only while the backend has not reported a fraction; the global reduced-motion rule freezes that spin and the percentage text carries the reading.

## States

| State            | Identity                                                     | Control                                                                          |
| ---------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| not installed    | name, description                                            | size, Download                                                                   |
| downloading      | name, description                                            | `Downloading...` in the size slot, one progress pill that opens Pause and Cancel |
| paused           | name, description                                            | `Paused` in the size slot, one dimmed progress pill that opens Resume and Cancel |
| verifying        | name, description                                            | indeterminate ring                                                               |
| ready, selected  | check after the name, outline on the row                     | size, Delete                                                                     |
| ready, installed | status "Downloaded"                                          | size, Delete                                                                     |
| unchecked        | status "Not checked yet."                                    | size, Delete                                                                     |
| download failed  | status "Download failed" in error ink, inline Details        | size, Retry                                                                      |
| check failed     | fit warning after the name, failure sentence, inline Details | size, Delete, or Download again when the runtime is missing                      |
| empty search     | "No models match" with a Clear search action                 | None                                                                             |

A row is a button only when the model can become active. Its download, delete and progress controls are siblings of that button, so using them never selects the model. A transfer carries one control, the progress pill, and the pill opens the menu that pauses, resumes or cancels, so the row never shows more than the boards draw.

## Accessibility

The select control is a native `button` labelled "Use {model}". Icon-only marks are `aria-hidden`. Each comparative column is `role="img"` labelled "{label}: {value} of 6. {description}", and the description says the ranking is not a benchmark. The progress ring is `role="progressbar"` with `aria-valuenow` and an `aria-valuetext` of the percentage. Every row action carries an accessible name that includes the model. Failure detail opens from a button with `aria-expanded` and `aria-controls`.

## Live-spec mapping

The row gap is patch-only because it comes from the manager's stack. The six scale steps are patch-only by design: the ranking comes from each model's documented strengths, so the scale is documentation rather than a measurement. Row radius follows the theme shape through `borderRadius: 1`.

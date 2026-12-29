# Local model catalogue (`local-model-catalogue`)

- Status: **recreated**. The real `LocalModelManager`, header, row, scale and progress ring, bound to a preview store.
- Source of truth: `apps/desktop/src/components/settings/local-models/LocalModelManager.tsx`, `ModelCatalogueHeader.tsx`, `ModelRow.tsx`, `ModelScale.tsx`, `ModelProgressRing.tsx`, `ModelMarks.tsx`, `model-catalogue.ts`.
- Used in: `apps/desktop/src/components/settings/AITranscriptionConfiguration.tsx` (settings and onboarding), `apps/desktop/src/components/onboarding/ChooseTranscriptionForm.tsx`.

## Purpose

One searchable list of every local transcription model. Each row states what the model is, what it runs on, how it ranks for speed and accuracy, how large it is, and the one action that applies in its current state, so a person picks a model without leaving the dialog.

## Visual tokens

| Element             | Value                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------- |
| Dialog width        | 860 px paper, 24 px content padding                                                       |
| Heading             | `h5` "Models", 600 weight, search field 280 px to its right                               |
| Device row          | `caption` facts (RAM, cores, GPU) plus the device select and the "Available models" count |
| Row radius          | theme shape 14 (`borderRadius: 1`)                                                        |
| Row gap             | 10 px (`Stack spacing 1.25`)                                                              |
| Row padding         | 16 px horizontal, 10 to 14 px vertical                                                    |
| Identity mark       | 28 px family mark (NVIDIA eye, OpenAI swirl)                                              |
| Identity            | name 15 px 600, description `caption`, state line `caption` with tabular numerals         |
| Comparative columns | Speed and Accuracy, 56 px each, label over a six-segment bar of 5x10 px steps             |
| Control column      | 216 px fixed, 76 px size slot, 32 px pill actions                                         |
| Pill actions        | `borderRadius: 999`, 13 px 600 label, contained for the primary action                    |

The identity, comparative and control columns keep fixed widths so a size, a bar and a button sit at the same x on every row. The comparative columns are hidden by a container query below 700 px, which is what keeps a narrow onboarding card readable.

## Motion

Rows crossfade their border on selection through `cssTransition`. The progress ring draws its arc from `strokeDasharray` and spins only while the backend has not reported a fraction; the global reduced-motion rule freezes that spin and the percentage text carries the reading.

## States

| State            | Identity                                                     | Control                                                     |
| ---------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| not installed    | name, description, acceleration · runtime · languages        | size, Download                                              |
| downloading      | status "Downloading...", bytes in place of the facts         | ring with percent, Pause, Cancel                            |
| paused           | status "Paused" in warning ink, bytes                        | ring in warning ink, Resume, Cancel                         |
| verifying        | status "Checking the download...", facts                     | indeterminate ring                                          |
| ready, selected  | check after the name, outline on the row                     | size, Delete                                                |
| ready, installed | status "Downloaded"                                          | size, Delete                                                |
| unchecked        | status "Not checked yet."                                    | size, Delete                                                |
| download failed  | status "Download failed" in error ink, inline Details        | size, Retry                                                 |
| check failed     | fit warning after the name, failure sentence, inline Details | size, Delete, or Download again when the runtime is missing |
| empty search     | "No models match" with a Clear search action                 | None                                                        |

A row is a button only when the model can become active. Its download, pause, resume, cancel and delete actions are siblings of that button, so using them never selects the model.

## Accessibility

The select control is a native `button` labelled "Use {model}". Icon-only marks are `aria-hidden`. Each comparative column is `role="img"` labelled "{label}: {value} of 6. {description}", and the description says the ranking is not a benchmark. The progress ring is `role="progressbar"` with `aria-valuenow` and an `aria-valuetext` of the percentage. Every row action carries an accessible name that includes the model. Failure detail opens from a button with `aria-expanded` and `aria-controls`.

## Live-spec mapping

Row radius and row gap are patch-only, because both come from the shared theme and the manager's stack. The six scale steps are patch-only by design: the ranking comes from each model's documented strengths, so the scale is documentation rather than a measurement.

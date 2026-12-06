# Overlay naming and icons: title ids are shared, Lucide is the icon baseline

## Context

Two pattern classes in the audit were found in more than one file and fixed only
where the audit's acceptance criteria reached. Both are recorded here so the next
person inherits the finding rather than the symptom.

**Dialog naming.** A dialog that renders `DialogTitleWithClose` is labelled, and
`useDialogTitleId` keeps one id flowing from the close button to the title to the
dialog's `aria-labelledby`. The audit found dialogs outside that component that
render their heading as plain text inside `DialogContent`, so the dialog had no
accessible name at all, and a few that generate their own id locally and get it
right. The gap is not "no `aria-labelledby` in the source"; MUI wires
`aria-labelledby` automatically from a `DialogTitle` child, and the audit's first
pass mistook the absence for the defect. The real gap is a heading that is not a
`DialogTitle` and not named by the shared id.

**Icons.** The design baseline is Lucide at 1.9 stroke, sized 22/20/18/16. The
audit found roughly fourteen sites importing `@mui/icons-material`, which draws at
a different weight and corner, and it found two `aria-label` strings written in
English in the source rather than through `react-intl`.

## Decision

`DialogTitleWithClose` and `useDialogTitleId` are the only way a dialog names
itself. A dialog that cannot use the component still has to pass the shared id to
`aria-labelledby`; a locally generated id is not a second pattern, it is the same
pattern and should be folded into the helper when the file is next touched.

New icon usage is Lucide, imported per icon, with `strokeWidth={1.9}` unless the
size makes that weight too heavy. `@mui/icons-material` stays in the dependency
tree because swapping every icon is a separate piece of work with its own visual
diff, but no new site is added.

`aria-label` never carries an English literal. It goes through `intl.formatMessage`,
or the control is named by visible text.

## Consequences

The naming fix and the icon fix are cheap per file and expensive per pattern, so
this record deliberately does not claim they are done. What it does is state the
shape the remaining files have to take, so the next pass is mechanical instead of
an audit: for each dialog, does its heading reach `aria-labelledby`; for each
icon, is it Lucide and is its label translated.

The audit's own acceptance criteria covered the overlays named in issue #437:
`AddTermDialog` now uses Lucide throughout and its two fields are named by visible
labels, and `AudioDialog` is fully named, including the sliders and the switch's
title and description. The remaining dialog files are listed in the pull request
with the count the audit measured, so the gap is a number the reviewer can check
rather than an impression.

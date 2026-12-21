# The post-processing dialog keeps one width in every mode

**Date:** 2026-12-21
**Status:** Accepted
**Surface:** the AI post-processing dialog opened from the AI and models settings page (`apps/desktop/src/components/settings/AIPostProcessingDialog.tsx`), issue #513.
**Decision owner:** the human picked the consistent sm width from measured options in the live preview.

## Context

The Local mode commit widened this dialog from `maxWidth="sm"` to `maxWidth="md"` so the Local style panel could pin its live preview in a 300px second column at its 820px container breakpoint. Measured in the desktop preview, the dialog then measured 900px in API, Local and Off alike. The API key cards and the Off notice stretched to 852px inside it. At the earlier sm width those sections measured 552px. The Local panel measured 526px plus a 300px preview column at the md width.

The AI models page itself measured the same card width in API, Local and Off, and every other settings page measured the same at a wide window. The page width was not the regression.

## Decision

The dialog stays at `maxWidth="sm"` with `fullWidth` in API, Local and Off. No width rule branches on the mode.

The Local panel is a container query surface. At the sm measure its container is narrower than 820px, so it stacks the preview below the controls. The controls lead in the DOM and in reading order either way. The wide pinned layout remains available where a genuinely wide container holds the panel, such as a wide onboarding pane or the preview catalogue demo.

## Consequences

Switching between API, Local and Off no longer changes the dialog width. The API and Off sections return to the measure they held before the Local commit. The Local preview in the dialog sits below its controls and scrolls with them, behind the existing more-below fade cue.

Do not widen this dialog again for one mode section. If a section needs a wider measure, give that section a wide container of its own or revisit this record with a measured option for the human to pick.

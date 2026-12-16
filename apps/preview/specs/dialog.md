# Dialog · DialogTitleWithClose (`dialog`)

- Status: **reused** — real MUI Dialog theme + real `DialogTitleWithClose`.
- Source of truth: `apps/desktop/src/theme.ts` (MuiDialog, MuiDialogActions), `apps/desktop/src/components/common/DialogTitleWithClose.tsx`.
- Used in: every MUI Dialog; title-with-close in AIAgentModeDialog, AIPostProcessingDialog (+ siblings).

## Purpose

Modal surface with optional close affordance in the title row.

## Visual tokens

Paper: level1, no image, radius `theme.shape.borderRadius` (14; the ladder is 7/14/28/999), hairline, premiumSurface.hover. A large chrome dialog uses `chromeDialogPaperSx` at 2x the token (28). Actions: padding 24/16/16. TitleWithClose: flex row, gap 1, small IconButton ml auto, aria “Close”, CloseIcon small.

## Motion

MUI dialog enter/exit (theme durations entering 250 / leaving 180).

## States

open / closed / backdrop-click + Esc (MUI) / focus trap / dividers content.

## Accessibility

MUI modal semantics: focus trap, Esc, aria-labelledby via DialogTitle, labelled close button.

## Live-spec mapping

Dialog radius live (MuiDialog paper slot → every dialog; theme.shape.borderRadius is the single source).

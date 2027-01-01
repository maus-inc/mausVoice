# Tooltip · Conditional · ToolParams · Bouncy (`tooltip`)

- Status: **reused** — real theme + real components.
- Source of truth: `apps/desktop/src/theme.ts` (MuiTooltip), `ConditionalTooltip.tsx`, `ToolParamsTooltip.tsx`, `onboarding/BouncyTooltip.tsx`.
- Used in: global (MuiTooltip); ToolParams in ToolPermissionPrompt; Conditional in SettingSummaryRow; Bouncy in TutorialForm.

## Purpose

Hover hints; conditional passthrough; JSON param inspector; onboarding attention bubble.

## Visual tokens

Themed tooltip: 13px/550, OVERLAY_RADIUS.tooltip (10px), padding 8/12, the tooltipBg/tooltipFg paint with the tooltipSurface.light lift in both schemes. ToolParams: InfoOutlined 16 secondary, cursor help, arrow top, pre-wrapped JSON (reason key stripped), renders null when empty. Bouncy: absolute bottom strip, 8px arrow in tooltipBg with the tooltip arrow shadow, tooltipBg fill and tooltipFg text, px2 py1, radius 1 (theme shape), tooltipSurface.light lift.

## Motion

MUI tooltip fades. Bouncy: 0.25s fadeInUp entrance after its delay, then two 1.6s nudges of 3px on cubic-bezier(0.34, 1.4, 0.64, 1) starting at delay + 0.4s, and they stop there; entrance only under reduced motion; exit fadeOutDown 0.2s forwards; pointer-events only while visible.

## States

hover / placement variants / conditional on-off / empty params null / bouncy show-hide-delay-align.

## Accessibility

MUI tooltips expose via aria on focus/hover. Bouncy is presentational (no role in source).

## Live-spec mapping

Tooltip radius live. Bouncy choreography patch-only → TutorialForm.

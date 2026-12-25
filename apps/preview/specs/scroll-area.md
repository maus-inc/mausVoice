# ScrollArea · overlay scrollbar (`scroll-area`)

- Status: **reused**. Renders the real `apps/desktop/src/components/common/ScrollArea.tsx` with the `useOverlayScrollbar` engine.
- Source of truth: `apps/desktop/src/components/common/ScrollArea.tsx`, `apps/desktop/src/components/common/overlayScrollbar.ts`.
- Used in: `apps/desktop/src/components/dashboard/DashboardPage.tsx`, `apps/desktop/src/components/dashboard/DashboardMenu.tsx`, `apps/desktop/src/components/onboarding/OnboardingCommon.tsx`, `apps/desktop/src/components/common/CollapsingHeaderPage.tsx`.

## Purpose

A page-level scroll container with a quiet, auto-hiding scrollbar. The viewport keeps native scrolling (wheel, keys, touch). The native bar is hidden and a thumb is drawn in a lane reserved beside the content, so the bar never sits on top of the content and the content never reflows when the thumb fades. The lane is reserved only while the content overflows, so a short page carries no empty gutter.

## Visual tokens

| Token         | Value                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Reserved lane | `SCROLLBAR_LANE_WIDTH` = 12px, shrinks to 0 while the content fits                                                              |
| Thumb         | `SCROLLBAR_THUMB_WIDTH` = 6px, radius 3px, centred in the lane                                                                  |
| Thumb tone    | `color-mix(in srgb, text.primary 50%, transparent)`, +12 on lane hover, +18 on thumb hover; measured 4.85:1 dark / 3.20:1 light |

## Motion

The thumb fades in on scroll, on pointer proximity to the lane, and while dragging, and hides after `hideDelay` (1000ms) idle. Reduced motion disables the opacity and colour transitions.

## States

`data-scrollbar-visible` (thumb opacity), `data-scrollbar-hover` (thumb brighten), `data-scrollbar-scrollable` (lane reserved). The thumb reveals on scroll and drags to scroll; the wheel is forwarded when it lands over the lane.

## Accessibility

Native wheel, keys and touch scroll the viewport, so the scrollbar never removes a keyboard or assistive path. The thumb is pointer-only and the lane carries the 3:1 non-text contrast floor when revealed.

## Live-spec mapping

Lane width (12px) is patch-only. Hide delay (1000ms) is a source setting. To change the lane width, edit `SCROLLBAR_LANE_WIDTH`; to change the hide delay, edit the `hideDelay` default in the two common files.

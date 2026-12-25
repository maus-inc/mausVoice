# Page-level scrollbars use a reserved lane and a painted thumb

Date: 2026-12-24
Status: accepted

## Context

Issue #539 asked for a quieter, calmer vertical scrollbar across the main
window. It asked for auto-hide at rest, reveal on scroll and on pointer
proximity, a smooth fade, a subtle hover response, a comfortable gap from
content, and a small outward positional correction.

The native scrollbar cannot meet that. Its `::-webkit-scrollbar-*` parts are
non-standard and not animatable, `scrollbar-width` has a discrete animation
type, pointer events over the native bar never reach the page, and Chromium
paints it as an overlay that sits on top of content. WebView2, WKWebView and
WebKitGTK also differ in whether the bar reserves layout width.

## Decision

`apps/desktop/src/components/common/ScrollArea.tsx` wraps each page-level
scrollport. The viewport keeps native scrolling (wheel, keys, touch) and hides
the native bar with `scrollbar-width: none` plus `::-webkit-scrollbar
{ display: none }`. A thumb is painted in a 12px lane reserved beside the
content, and `useOverlayScrollbar` in `overlayScrollbar.ts` maps scroll position
to the thumb, reveals on scroll and proximity, fades after 1000ms idle, and
handles thumb drag and track paging.

The lane is reserved only while the content overflows. Content can only grow
into overflow, so the value cannot oscillate, and a short page carries no empty
gutter. Because the lane sits beside the content rather than over it, the
scrollbar never covers content and the content never reflows when the thumb
fades.

The thumb colour is `color-mix(in srgb, var(--mui-palette-text-primary) N%,
transparent)`, which flips with the colour scheme because the variable flips.
The revealed thumb carries the scroll position, so it meets the WCAG 1.4.11 3:1
non-text contrast floor with a 50% mix in both schemes, measured at 4.85:1 on
the dark panel and 3.20:1 on the light panel, with a higher mix on hover. A
single mix is used because `theme.palette.mode` does not track the CSS scheme.

To place the bar at the window edge without shrinking content, the dashboard
content box gives up its 12px right padding and the scrollport's lane fills it,
so the content keeps the width it had under the old padding.

## Rejected

Styling the native bar through `::-webkit-scrollbar-*` and `scrollbar-color`:
no opacity transition, no proximity reveal, no hover animation, and an overlay
bar that covers content.

A per-scroll React state for visibility: every scroll would re-render. The
implementation writes `data-scrollbar-visible` and `data-scrollbar-hover` on the
root and lets CSS transition opacity and colour.

## Consequences

The thumb is a pointer affordance only. Keyboard and wheel scrolling stay
native, and the scroller is still reachable and scrollable without the thumb, so
hiding the native bar does not remove a scroll method. Drag and track paging are
secondary to wheel and keys.

The chat transcript panels keep the native `FadingScrollArea`; this covers the
page-level scrollports (dashboard content, dashboard navigation, settings and
list pages, `PageLayout`, onboarding).

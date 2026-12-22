# PageLayout · SplitLayout · Section · SettingSection · FadingScrollArea · CollapsingHeaderPage · ScrollListPage (`layout`)

- Status: **reused** — all real components.
- Source of truth: `PageLayout.tsx`, `SplitLayout.tsx`, `Section.tsx`, `SettingSection.tsx`, `FadingScrollArea.tsx`, `CollapsingHeaderPage.tsx` (+ `collapsingHeader.ts`), `ScrollListPage.tsx`.
- Used in: Settings (CollapsingHeader); Apps/Dictionary/Styling/Transcriptions pages (ScrollList, which is CollapsingHeaderPage plus rows); ConversationLayout/ListLayout (Fading); settings dialogs (Section/SettingSection); AppWrapper + ErrorBoundary (PageLayout).

## Purpose

App shell (TitleBar + header + scroll content), weighted panes, settings rows/groups, fading scroller, infinite list template.

## Visual tokens

PageLayout: full-bleed stack level0, header px .5/1 pt .5, content scroll. SplitLayout: weight-fraction columns, zero-weight unmounts (sticky once shown). SettingSection: row spacing 2 center/space-between; title body1/600, desc body2 secondary. Section: h6 bold + optional checkbox (ml 1 pt 1), desc body2 mt 1, children mt 2, mb 4; blocked → 30% opacity + not-allowed tooltip veil overlay. CollapsingHeaderPage: a page-owned scroller under a sticky caption band on level0 at appBar z; the title renders at h5 and scales up to the h4 size, the subtitle fades out by half the collapse; band padding pt 1 / pb 4 expanded and pt 1 / pb 1 collapsed; the scroller's scroll-padding-top tracks the band height so keyboard focus never lands under it; under a 420px window height the band neither collapses nor sticks: it scrolls away with the page so it cannot cover every focusable row, and it sticks and collapses again above that height. ScrollListPage: header/content maxWidth sm, a required emptyState (a page with no rows must name why, through EmptyState), hasMore/onLoadMore. EmptyState and ListLoadErrorState share the StateMessage frame (h2 at h6/600, body2 secondary capped at 46ch, one action) and differ only in that action: a contained fill for a settled empty surface, an outlined pill retry for a failed read. The frame takes density=compact for a narrow rail: the title becomes a body2/600 paragraph instead of an h2, spacing drops to 0.75, and the description loses the 46ch cap, because a 232px column cannot carry a display heading. The frame and every frame it backs carry data-state-message and data-density, and EmptyState adds data-empty-state.

## Motion

Native scroll drives the collapse. collapsingHeader.ts writes --p = min(scrollTop / collapseDistance, 1) on the scroller and the band's height, the title scale and the subtitle opacity are calc() functions of --p, so the band follows the scroll with no transition. Reduced motion snaps --p to 0 or 1.

## States

header/footer slots · weights · enabled toggle on/off · blocked + reason · fade edges · items/empty/loading-more.

## Accessibility

Section toggle is a clickable Box — UNKNOWN: no checkbox role/keyboard in source (flag as gap; SettingSection actions are caller-provided). CollapsingHeaderPage renders exactly one h1 and its two measure clones are aria-hidden spans that hold no headings. ScrollListPage title/action are text + caller nodes.

## Live-spec mapping

Patch-only per component → listed pages/dialogs.

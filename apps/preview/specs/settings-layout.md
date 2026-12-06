# SettingsLayout (`settings-layout`)

- Status: **reused** — the production Settings shell.
- Source of truth: `apps/desktop/src/components/settings/SettingsLayout.tsx` and `apps/desktop/src/components/settings/SettingsLayout.test.tsx`.
- Used in: every dashboard Settings route.

## Purpose

Find and move between Settings pages without letting the dashboard sidebar dictate the Settings layout breakpoint. The available Settings content width controls when its navigation becomes a side rail. The reading column owns its scroll, and its caption heading shrinks and sticks to the top of the column as the page scrolls under it, so the page keeps its name in view beside a rail that never moves.

## Responsive states

- Below a 680px Settings container width: search sits above navigation; navigation links wrap above the page content. Do not create a horizontal scroll strip.
- At and above 680px: a 208px side rail holds search and vertically stacked page links, separated from the reading column by 32px. The page's 24px total outer inset leaves 416px for content at the threshold.
- Search fills the compact rail width and caps at 360px when the compact Settings surface has more room.
- The reading column is a `CollapsingHeaderPage` pane: expanded, the `h4` title and its description take 122px at the default window size; collapsed, an `h5` title in a 48px band. The band spans the column with no gutter of its own. In the compact state the band sits under the wrapped section links, which stay fixed above it.

## Visual tokens

- Container query: `settings-layout` at `min-width: 680px`.
- Wide rail: 208px; split gap: 32px; outer inset: 24px total.
- Search placeholder: full-opacity `text.secondary` in both schemes.
- Colors and surfaces come from the desktop theme; this shell adds no independent surface treatment. The caption band paints `level0`, the page canvas.
- Page description: `subtitle1` in `text.secondary`, capped at 72ch; it fades out by half the collapse.

## Motion

The caption collapse is the shared `CollapsingHeaderPage` motion (see `layout`): native scroll drives `--p`, no transition, reduced motion snaps. Page navigation follows the router; the pane returns to the top when the page changes, and a hash deep link keeps its own anchor scroll.

## States

- Current page marked with `aria-current="page"`.
- Search: idle, matching results, empty results, keyboard shortcut focus, Escape clears the query.
- Re-entry redirects to the remembered Settings page.
- Search replaces the page with results that open at the top of the pane and the band names them "Search settings"; typing on leaves the results where they are scrolled, and clearing the query restores the page heading and the page at the top, unless a hash deep link keeps its own anchor scroll.

## Accessibility

- Navigation is a labeled `<nav>` of real links with keyboard-operable destinations.
- Search has the accessible name "Search settings" and announces result counts through a status region.
- Navigation remains visible without horizontal scrolling in the compact state; selected page is exposed with `aria-current`.
- Exactly one `h1` names the page or the search results. The pane's `scroll-padding-top` tracks the band, so a focused row never stops underneath it.

## Live-spec mapping

`apps/preview/verify-harness/settings.tsx` renders the production shell. Verify Shortcuts and AI and models in light and dark across 800–1000px, including both sides of the 680px container threshold.

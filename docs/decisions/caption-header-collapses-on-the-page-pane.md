# List and Settings pages keep their caption in view, on a pane the page owns

Date: 2026-12-01
Status: accepted, amended 2026-12-03

## Amendment, 2026-12-03

Home does not adopt the band. Its adoption shipped in the first cut of this
change and was withdrawn before merge at the product owner's request: on a
dashboard of cards and lists the shrinking greeting read as unnecessary and
unattractive, where on a list or a settings page it keeps the page's name in
view over content that otherwise has none. Home stays on `DashboardEntryLayout`
and scrolls in the dashboard shell's `main` as it did before. Everything below
that describes the shell, the engine, Settings and the list pages still holds.
Passages that presented Home as a caller are revised in place, and the two
shell props that existed only for Home, `titleSx` and `subtitleMeasure`, are
removed with it. The Home-only consequences are kept, struck through, because
they explain the rules that were built for it and that other callers inherit.

## Context

The Dictionary, History, Styles and Apps pages have a caption title that
shrinks and sticks to the top while the list scrolls under it. Settings did
not: the page name and its description scrolled away while the rail beside
them stayed put, so a long page lost the name of the page it was. Home never
had a caption to keep, and is out of scope (see the amendment).

The mechanism lived inside `ScrollListPage`, which is a list: rows, an empty
or loading state, a pager. Settings is a persistent shell around routed
pages, not a list, so it could not adopt the component, and copying the
collapse into it would have made two owners of one motion.

Settings also scrolled in the dashboard shell's `main`, not in a pane of
their own. The band has to be the first child of the element that scrolls and
the only sticky thing in it. `main` cannot host that for Settings: its two
columns would need the band to cover one of them, and the shell resets
`main` on settings page changes with a deep-link exception that the page
would have to reproduce.

`apps/desktop/DESIGN.md` already says each route owns the scroll.

## Decision

1. The collapse is a shell, `CollapsingHeaderPage`, and `ScrollListPage` is a
   thin wrapper that feeds it rows. The scroll-to-progress module is renamed
   `collapsingHeader.ts` with it, since nothing in it is about lists.
2. The shell owns the pane: a `height: 100%` root, one scroller, the sticky
   band as the scroller's first child, the caller's body after it, a spacer
   that keeps `scrollHeight` constant through the collapse, and the two hidden
   measure clones. The clones are `visibility: hidden` for the tab order and
   `opacity: 0` for the paint: visibility is inherited and a descendant can
   set itself visible again, as the 3D keycap legend does, and a legend showed
   through the clone over the page under the band while the first cut was
   being measured.
   Callers own the body's width and gutters, because the adopters
   differ: lists centre rows at `sm`, Settings has no gutter.
3. The band's inner container takes `headerContainerProps`. The measure clones
   share them, so a band measured is the band drawn. Settings passes the
   reading column's own geometry, and the list pages pass `maxWidth: "sm"`.
4. Settings opens the pane in its reading column. The frame and the split
   stack are `height: 100%`; the column is `minHeight: 0` and stretches in the
   wide layout. The heading and description move into the band as title and
   subtitle; the search state names the results from the same band and drops
   the description. A registry-less page, which is on its way to the entry
   redirect, is named "Settings" for the one frame it exists.
5. The pane returns to the top when `resetKey` changes to a non-null value.
   Settings passes `hash ? null : pathname`: a new page starts at the top,
   and a hash leaves the scroll to whatever owns it, which item 9 settles: a
   live anchor on the page keeps its destination, and a stale one owns
   nothing, so the reset still happens through the anchor hook rather than
   through this key. The dashboard shell keeps its own reset on `main`; with
   the pane owning the scroll it is inert for Settings and still the shell's
   contract for any other persistent route.
6. The scroller's `scroll-padding-top` is the band's own height expression,
   `calc(collapsed + distance * (1 - var(--p)))`. Chromium treats a focused
   element inside the scroll-padding region as not visible and scrolls it
   clear; without the inset a row under the band stays there on focus. The
   same gap existed on every list page.
7. The band drops its `pr: 2`. Padding on the centring box moved the header's
   container 8px left of every row's container on all platforms; measured at
   x 386.5 against 394.5 before, and equal after.
8. A subtitle that has faded out leaves the tab order and the pointer. Its
   opacity is `clamp(0, 1 - 2p, 1)`, so it is gone at half the collapse; the
   engine sets one attribute at that threshold and marks the subtitle `inert`
   with it, and the scroller's one rule takes the subtree out of the pointer.
   The engine reads the subtitle through a getter on every write and after
   every commit that changes whether one is mounted, never once at attach:
   Settings drops its description for the results view and mounts a new node
   when the query clears, and that node can arrive while the band is
   collapsed with no scroll to follow. It enters the state already written.
   The rule matters most for a subtitle that carries a control, which the
   first Home cut did: without it a keyboard user could tab to a button that
   was clipped and invisible.
9. The pane resets on the page unless a live anchor owns the scroll. Settings
   asks its anchor hook, which judges each hash by a lookup run for that
   hash: a row on the page keeps its own scroll destination, a stale deep
   link to a row that is not there resets the page to its top like any other
   page change. The verdict is filed against the hash it ran for, so a late
   lookup can never be read against the next address. A hash in any other
   form is never looked up, so it owns nothing and the page resets. The
   search results are another content under the band, named by it, and no
   anchor owns the scroll while they stand in for the page: the key names
   them for as long as a query is active, so they open at the top and typing
   on does not move them, and clearing the query hands the key back, so the
   page returns at the top unless a live anchor owns the scroll. The hash
   effect runs only on a navigation, so when the results close by hand on an
   unchanged address that names a row, the page asks the hook for that row
   itself; a hit closes them on its way to a row and brings it in already,
   so that closing is not asked again.
10. Below a 420px window height the band does not collapse. The query is one
   named constant that the engine and the shell both read: the engine writes
   no progress there, so the subtitle stays live, and the shell's rule that
   lets the band scroll away is keyed on the same string.
11. The two title sizes are compared per line. The visible title is the
   collapsed size laid out at the band's full width, so it wraps as the
   collapsed clone does and never as the expanded clone, which is wider per
   glyph. Each clone's computed line height is read with its height, so an
   expanded clone that wraps counts as another line, not a bigger size.
   The rule was found on a long localized title in an 800px window, which an
   earlier cut of the shell painted at 2.6 times, past the band. The expanded
   band also leaves out the lines only the clone took, so no gap is kept for
   a line that never shows.

## Consequences

- `ScrollListPage`'s rendered rows are unchanged: one `Container` per row,
  directly in the scroller. Its empty and loading view keeps a full,
  non-collapsing header.
- Settings' heading line box starts 8px lower than before, on the band's
  `pt: 1`, which is the rhythm the list pages already use.
- ~~Home's greeting gains a real `h1`. It was an `h4` with no `h1` on the
  page.~~ Withdrawn with Home's adoption.
- ~~Home's title-to-hint gap is the shell's 12px, where it was 4px. The gap
  under the hint, to the cards, is unchanged at 28px.~~ Withdrawn with it.
- A title that nearly fills its column at the collapsed size is painted at
  the expanded line height, which is about seven percent narrower than the
  `h4` glyphs, so it still fits where the `h4` clone wrapped. A title that
  runs past the column anyway is left clipped at the band's edge rather than
  truncated: headings wrap everywhere else in the app, and a page name that
  fills the 800px minimum window is the only case. The review finding that
  first named this limit was about the Home greeting with a long first name,
  and Home no longer has the band, so that case cannot arise.
- Help is the last page that scrolled in `main`, and it adopts the shell
  too. Its heading and description move into the band, the tip cards run
  under it in the same `sm` column, and the pane is the page's one scroller,
  which is what `DESIGN.md` asks of a route. The page's test used to pin
  "no nested scroll wrapper"; what it guarded against is a second scrollbar,
  and it now pins that instead: the pane is the only scroll container and
  `main` has nothing left to scroll. Home is the one dashboard route with a
  page header that still scrolls in `main`, by the owner's choice. Chats has
  no caption header to collapse: it is a conversation list beside a
  conversation, and its only headings are a small label and the empty
  state's greeting.
- The list pages inherit the `scroll-padding-top` fix and the 8px alignment
  fix without any change to their own code.

## Failed approaches

- Sticking the band to the dashboard shell's `main`. The band must span the
  scroller, and Settings' rail is a sibling column that is itself sticky; two
  sticky children of one scroller compete for the same top edge.
- A numeric `maxWidth` on the band's `Container`, tried for the first Home
  cut. MUI types `maxWidth` as a breakpoint or `false`, and a breakpoint
  cannot express a 668px column with 24px gutters. The shell takes container
  props and the caller set both in `sx`.
- A band inset of its own for Home, in that same cut. It gave the band the
  28px inset the banner and the lists use, which put the greeting 28px inside
  the cards' edge on a 668px canvas and wider, and 4px inside below it,
  because the band centred in the canvas while the frame centred in the
  body's gutters.
- Per-element `scroll-margin-top` on focusable rows instead of the pane's
  `scroll-padding-top`. It has to be set on every focusable node the page
  ever renders, and rows mount after the band measures. The pane-level inset
  is one declaration that covers every descendant.
- Moving the shell's settings scroll reset out of `DashboardPage`. Its test
  pins the behaviour with a stand-in shell that owns no pane, so the reset
  stays there and Settings adds its own on the pane it now owns.

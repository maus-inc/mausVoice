# Empty-state inventory for the desktop app (#306)

Date: 2026-12-21

## Why this exists

Issue #306 asks for useful empty states throughout the desktop app. A change
that improves five surfaces and leaves six inconsistent ones has not done that,
so the work started from a full inventory of every surface that can render with
zero content. This record is that inventory, with the reason each surface can be
empty and the action it offers.

One rule applies to every row that has an action. A screen carries exactly one
primary button, so the empty state offers its own only where the page header
has none, or only a quiet one. Where the header already carries the prominent
primary (the styles page's contained "Add Style", the history page's outlined
"Import audio" pill), the empty state explains the state and leaves the action
where it already is, because two controls with the same label on one screen
read as a mistake.

The distinction that drives every row: a surface is empty when it settled
successfully and has nothing to show. A surface that is still reading from its
repository shows a skeleton, and one whose read failed shows a retry. Those stay
separate components, because a skeleton and a retry answer different questions
than "you have not created anything yet".

## Shared frame

`apps/desktop/src/components/common/StateMessage.tsx` is the frame: an `h2`
heading, one sentence of explanation, and at most one action. It carries
`data-state-message` so tests and captures can find it.

- `EmptyState` (`common/EmptyState.tsx`) adds `data-empty-state` and, only when
  the caller passes one, a single button. It takes an optional leading `icon`,
  and `outlined` for the case where a quieter action is still wanted.
- `ListLoadErrorState` (`common/ListLoadErrorState.tsx`) adds a retry.
- `ScrollListPage` (`common/ScrollListPage.tsx`) takes `emptyState`,
  `loadingState` and `loading` and picks between them, so a list page does not
  hand-roll the branch.

## Inventory

Every data-driven surface in `apps/desktop/src/components`, with the reason it
can be empty and the action it offers.

| Surface | File | Reason it can be empty | Action | Disposition |
| --- | --- | --- | --- | --- |
| Conversation rail | `chats/ConversationListLayout.tsx` | First run, no conversations | None, the rail's New Thread button starts one | Covered: `StateMessage`, compact density |
| Conversation rail, failed read | `chats/ConversationListLayout.tsx` | The conversation repo read failed | "Try again" | Covered: `ListLoadErrorState`, compact density |
| Conversation rail, filtered | `chats/ConversationListLayout.tsx` | Search matched nothing | "Clear search", focus returns to the field | Covered: `StateMessage`, compact density |
| Chat pane | `chats/ConversationLayout.tsx` | New conversation, no messages | Three starter prompts as chips | Covered: `StateMessage`, starters kept |
| Chat route, no selection | `chats/ChatsPage.tsx` | No conversation open | Starter chips and the composer | Deliberate display variant: the `h1` hero is the only heading on the route |
| Dictionary | `dictionary/DictionaryPage.tsx` | No terms added | "Add a term" | Covered: `EmptyState` |
| History | `transcriptions/TranscriptionsPage.tsx` | No dictations yet | None, the header's "Import audio" pill already acts | Covered: `EmptyState` |
| Home, recent transcriptions | `home/HomeRecentTranscriptions.tsx` | No dictations yet | "Open history" chip | Compact card variant: a panel inside the home grid, so it keeps a `body2` title instead of a page heading |
| Home, activity heatmap | `home/ActivityHeatmap.tsx` | A year with no dictations | None | No empty state: the grid is the content and an empty year is data |
| Apps | `apps/AppsPage.tsx` | Integrations not configured | None, nothing can be created yet | Covered: `EmptyState` |
| Writing styles, manual | `styling/ManualStylingLayout.tsx` | No styles | None, the header's contained "Add Style" already acts | Covered: `EmptyState` |
| Writing styles, per app | `styling/AppStylingLayout.tsx` | No app has been registered yet | Three numbered registration steps, the page's only guidance | Covered: `StateMessage` with the steps intact |
| Settings search | `settings/SettingsSearchResults.tsx` | Query matched no setting | "Clear search" | Inline panel variant: a muted line and a text button, because a page heading inside the settings body would outrank the settings page title |
| Settings, API keys | `settings/ApiKeyList.tsx` | No key for this provider yet | "Add API key" with the add glyph opens the card form | Covered: `EmptyState` |
| Settings, model picker | `settings/OpenRouterModelPicker.tsx` | Search matched nothing, or no models returned | None, the search field sits directly above | Inline popover note, because the picker is a menu body rather than a page |
| Settings, trusted devices | `settings/MultiDeviceDialog.tsx` | No paired device | "Add device" in the section header | No empty state: the section description already explains the state, so a second sentence would repeat it |
| Settings, style shortcuts | `settings/StyleHotkeysDialog.tsx` | No style exists to bind | None available | Inline muted line: a dialog body does not carry a page-sized frame |
| Settings, app keybindings | `settings/AppKeybindingsDialog.tsx` | No app registered yet | None available | Inline muted line, same reason |
| Settings, voice activation | `settings/VoiceActivationSettingsSection.tsx` | No saved recording | "Record phrase" sits in the section header | Inline caption, because the caption already states the retention rule |
| Changelog | `root/ChangelogDialog.tsx` | A release shipped without notes | None | Inline note: a missing release body is a field, not a page |
| Style profile preview | `settings/LocalStyleProfilesSettings.tsx` | Nothing to preview yet | None | Inline note inside a form, same reason |

Static configuration arrays (hotkey actions, languages, providers, retention
options) cannot be empty, so they carry no empty state.

## What changed in this pass

The inventory found four places that replaced a whole body with bespoke markup
while every sibling used the shared frame, and one of them had grown its own
copy of that frame. They now use the shared one.

- `chats/ConversationLayout.tsx`: the pane keeps its three starters and gains
  the shared heading.
- `chats/ConversationListLayout.tsx`: the local `EmptyListMessage` duplicated
  `StateMessage` line for line with a smaller title, and the rail's failed read
  drew a fourth variant of the retry frame. Both are gone. The rail now uses
  `StateMessage` and `ListLoadErrorState` at compact density.
- `settings/ApiKeyList.tsx`: the bespoke `subtitle1` block became `EmptyState`,
  which also gives it the `h2` level and the `data-empty-state` marker.
- `styling/AppStylingLayout.tsx`: "How it works" keeps all three steps, now in
  the shared frame.

`StateMessage` gained three things to make that possible without copying
markup. Its description renders in a `body2`-styled `Box` rather than a
`Typography`, so a caller can pass several lines. It takes a `density` of
`page` or `compact`, where compact drops the `h2` for a `body2` paragraph and
tightens the spacing, because a 232px rail cannot carry a display heading. And
it carries `data-state-message` plus `data-density`, so tests and captures can
tell the two apart.

## Correction, 2026-12-21: the pixels overruled two of these rows

The first pass gave the empty history page a contained "Import audio" and the
empty styles page an outlined "Create a style", and a test asserted each one.
Rendering both pages showed the header already carries that same action as a
prominent pill (history) or a contained button (styles), so the page showed the
same label twice, a few hundred pixels apart. The empty state now explains and
the header acts on those two pages. The rule above is the corrected one.

The same pass caught the opposite mistake. `EmptyState`'s action had no icon
slot, so moving the API-key block onto it silently dropped the `Plus` glyph the
button had carried, while every other add control in the app keeps one. The
action type takes an optional `icon` now, and `settings/ApiKeyList.tsx` passes
the same `Plus` it used before.

Both findings came from looking at the captured frames rather than the diff,
which is why the pair of captures lives in the pull request.

## Tests that hold the shape

- `common/EmptyState.test.tsx`: title, description, action, and the quieter
  `outlined` variant.
- `chats/ConversationLayout.test.tsx`: the empty pane renders the shared frame,
  the heading uses the active locale, and the three starters survive.
- `settings/ApiKeyList.test.tsx`: the empty frame renders and its single action
  opens the add-card form.
- `chats/ConversationListLayout.loading.test.tsx`: the settled rail uses the
  compact density, with a paragraph title rather than an `h2`.
- `styling/StylingLayouts.loading.test.tsx`: loading, error and empty stay
  distinct on both styling pages, the manual empty state carries no button
  because the header holds "Add Style", and the app page keeps all three
  registration steps.
- `transcriptions/TranscriptionsPage.loading.test.tsx`: the empty history page
  carries no button, and the header's "Import audio" still opens the dialog.
- `common/ScrollListPage.loading.test.tsx`: the page picks loading, error or
  empty from the props rather than guessing.

## Two review findings that were checked and declined, 2026-12-22

A review bot flagged `sx={{ typography: "body2" }}` on the description `Box` as
an invalid prop. It is valid. `@mui/system` declares `typography` in
`defaultSxConfig` with `cssProperty: false` and `themeKey: "typography"`, which
expands the whole variant onto the element. The `Box` is deliberate rather than
a `Typography`, because the children include a `Stack` of numbered steps, and a
`Typography` would nest block elements inside a paragraph. The rendered
Dictionary and Styles frames show the description at body2 size.

The same bot asked for the compact title to become an `h2` with an inherited
font size. It stays a paragraph. The rail is 232px wide, its page already has an
`h1`, and the base rail rendered this text as a `body2` paragraph, so an `h2`
would add an outline entry for a state rather than for content. The pane-level
frame, which is the one a person reads as a titled state, does render an `h2`.

A third finding was real and is fixed. The new Dictionary action had copied a
`strokeWidth` of `2` from that page's header, while 124 icons under
`apps/desktop/src` use `1.9` and only 18 use `2`. Both Dictionary controls now
use `1.9`, which is what the API-key card and its header already used.

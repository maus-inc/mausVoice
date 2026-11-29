# Interaction, loading-state, and visual-craft research

Extends [`motion-research-sources.md`](./motion-research-sources.md) (72 motion-focused
URLs) into the broader interaction-quality surface that #406 §3–§6 asks for: loading
and progress states, micro-interaction craft, typography/visual stability, and the
accessibility/touch details that make an interface feel finished. This is a source
ledger plus an actionable principle extract, not a claim that every linked page was
read line by line. Fetch status is recorded honestly per source.

The repo's own [`apps/desktop/DESIGN.md`](../apps/desktop/DESIGN.md) and
[`design-system-baseline.md`](../apps/desktop/docs/design-system-baseline.md) remain the
authority. External material is supporting evidence; where it conflicts with the
repo's established conventions (for example the baseline's chrome-tinted `outline`
focus ring versus Rauno's box-shadow preference), the repo wins and the difference is
noted rather than imported.

## New sources fetched for this pass

| #   | Source                                                                                                                                                    | Fetch                     | Contribution                                                                                                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 73  | [NN/g: Skeleton Screens 101](https://www.nngroup.com/articles/skeleton-screens/)                                                                          | full                      | Skeletons are for full-page loads with predictable structure; match the final geometry; static/animated/frame-display types; frame-display is not recommended; decision rules by wait length. |
| 74  | [NN/g: Progress Indicators](https://www.nngroup.com/articles/progress-indicators/)                                                                        | full                      | Visibility of system status; immediate feedback on every action; spinner for 2–10s, percent-done for ≥10s or record-series; never a static "Loading…"; explain the wait; allow cancel.        |
| 75  | [Emil Kowalski: Great Animations](https://emilkowal.ski/ui/great-animations)                                                                              | partial (demo-heavy)      | Natural springs, ease-out under ~300ms, purpose, frequency (never animate keyboard-initiated actions), transform/opacity for composite-only work.                                             |
| 76  | [Emil Kowalski: You Don't Need Animations](https://emilkowal.ski/ui/you-dont-need-animations)                                                             | search excerpt            | Purposeful animation; press scale acknowledges input; toast enter/exit gives spatial consistency; delight only for rare interactions; <300ms; tooltip delay then instant sibling hover.       |
| 77  | [Rauno Freiberg: Web Interface Guidelines](https://interfaces.rauno.me/)                                                                                  | full                      | Concrete interactivity/typography/motion/touch/a11y/design checklist (extracted below).                                                                                                       |
| 78  | [Rauno Freiberg: Invisible Details of Interaction Design](https://rauno.me/articles/invisible-details-of-interaction-design)                              | not fetched (site blocks) | Referenced via secondary coverage only; interruptibility, momentum, Fitts's law, fidgetability. Not claimed as read.                                                                          |
| 79  | [Loading skeleton problem (Dolfy)](https://www.dolfy.ai/blog/loading-skeleton-spinner-problem-mobile-apps)                                                | search excerpt            | Layout-matched skeletons from tokens; skip skeleton under ~150–200ms; error replaces skeleton, never lingers.                                                                                 |
| 80  | [Skeleton Screen UI for SaaS (Foundey)](https://foundey.com/blog/skeleton-screen-ui-design)                                                               | search excerpt            | Per-component independent loading/error/empty; progressive loading; never block the whole dashboard on the slowest call; button actions get a button spinner, not a context skeleton.         |
| 81  | [Perceived performance psychology (Tim Graf)](https://timgraf.com/ui/the-psychology-of-perceived-performance-why-skeleton-screens-beat-spinners-in-2026/) | search excerpt            | "Mental silence" during loading; infinite-skeleton anti-pattern; ~10s timeout to error; dark-mode skeleton slightly lighter than surface.                                                     |
| 82  | [Loading states in mobile apps (Appy Pie)](https://www.appypie.com/blog/loading-states-mobile-apps)                                                       | search excerpt            | Wait-time→pattern table; spinner on the button for short actions; skeleton inline for content; never show nothing; disable buttons during async to prevent re-tap.                            |

## Extracted principles

### Loading and progress states (NN/g + practitioner)

1. **Distinguish loading, empty, error, and unavailable.** A blank or "no items yet"
   screen during a fetch reads as broken or as genuinely empty. The empty state may
   only appear once a load has settled with zero results. (#406 §4, NN/g.)
2. **Match the skeleton to the final geometry.** Same row shapes, spacing, and count
   band, so content swaps in without a layout pop. A generic three-bar skeleton leaves
   perceived-speed value on the table. (NN/g, Dolfy.)
3. **Choose the treatment by wait and structure.** <~200ms–1s: render content directly,
   no loader (a flash reads as a glitch). Content with predictable structure loading
   1–10s: content-shaped skeleton. Isolated action: a spinner on the control itself,
   not a skeleton of the surrounding context. ≥10s or record-series: determinate
   progress with a step/estimate and a cancel. (NN/g, Foundey, Appy Pie.)
4. **Retain settled content during background refresh.** Never re-skeleton over data
   the user already has; refresh in place. (Repo `useHeatmapPresentation`, NN/g.)
5. **Never leave an infinite skeleton.** On failure, replace it with a clear error and
   a retry; a skeleton that never resolves reads as broken. (NN/g, Tim Graf, Dolfy.)
6. **Progress must be honest.** No invented percentages or fake completion; static
   "Loading…" text is not a progress indicator. (NN/g, #406 §4.)
7. **Skeletons live in the token system.** One pulse/shimmer duration and theme-aware
   skeleton colours, referenced everywhere; dark-mode skeleton slightly lighter than
   the surface; respect reduced motion; subtle, not aggressive shimmer. (Dolfy, Tim
   Graf, repo `skeletonPulse`.)
8. **Load independently, progressively.** Each dashboard/list region owns its own
   loading/error/empty and resolves when its data arrives; do not block the page on
   the slowest call. (Foundey.)

### Micro-interaction craft (Rauno, Emil)

9. **Acknowledge input immediately.** A press scale (~0.96–0.97, not 0.8) or state
   change confirms the action registered; without it users re-click. Disable buttons
   after submission to prevent duplicate requests. (Rauno, Emil, NN/g.)
10. **Feedback relative to its trigger.** Inline checkmark on copy, not a toast;
    highlight the offending input on form error. (Rauno.)
11. **Frequent, low-novelty actions stay immediate.** No extraneous animation on
    right-click menus, list add/delete, trivial hovers, or keyboard-initiated actions.
    (Rauno, Emil.)
12. **Animation proportional to trigger size.** Dialogs fade/scale from ~0.8, not 0→1;
    ≤200ms for immediacy. (Rauno.)
13. **Toggles take effect immediately**, no confirmation step. (Rauno.)
14. **No dead areas between list controls**; grow padding instead. Decorative layers
    disable `pointer-events`; interactive content disables `user-select`. (Rauno.)
15. **Looping animations pause off-screen** to offload CPU/GPU. (Rauno.)

### Typography and visual stability (Rauno)

16. **Font weight must not change on hover/selected** — it shifts text width and
    causes layout movement. Indicate selection with colour/background, not weight.
17. **Tabular figures** (`font-variant-numeric: tabular-nums`) for timers, counts, and
    tables so changing digits do not shift layout.
18. **Theme switching must not fire interaction transitions** (hover/colour transitions
    meant for explicit input should be suppressed during a scheme change).

### Accessibility and touch (Rauno, W3C — already in the motion ledger)

19. Icon-only controls need an explicit `aria-label`; hover tooltips must not contain
    interactive content; a tooltip explaining _why_ a control is disabled is legitimate
    when wrapped so it remains reachable (the repo's `PostProcessingDisabledTooltip`).
20. Hover affordances need a resting state under `@media (hover: none)`; hover states
    must not flash on touch press (`@media (hover: hover)`).
21. Reduced motion suppresses nonessential movement while preserving state, focus, and
    direct manipulation; subscribe to live preference changes.

## Confirmed findings mapped to these principles

- **F16 — font-weight layout shift.** `settings/SettingsLayout.tsx` nav link
  (`fontWeight: selected ? 600 : 500`) and `settings/OpenRouterModelPicker.tsx`
  (`fontWeight: selected ? 600 : 400`) change weight on selection, shifting text width.
  Selection is already carried by colour / `activeRowSx`; the weight change is
  unnecessary movement (#406 §3). Fix: constant weight, keep the existing colour wash.
- **F1/F4/F5 — History & Home recent transcriptions loading vs empty/error.**
  `TranscriptionsSideEffects` and `HomeSideEffects` load transcriptions asynchronously
  on mount, but `ScrollListPage` and `HomeRecentTranscriptions` rendered `"No
transcriptions yet."` whenever `items.length === 0`, and `refreshVisibleTranscriptions`
  never updated the dead `transcriptions.status` field. Fix: drive `status` through
  `refreshVisibleTranscriptions`, preserve settled `status: "success"` and
  `transcriptionIds` across route exits and background refreshes, add `loading` +
  `loadingState` support to `ScrollListPage` (`HistoryListSkeleton`, shared
  `skeletonBarSx`), render a 2-row skeleton and retryable error state in
  `HomeRecentTranscriptions`, and reserve `"No transcriptions yet."` for settled
  zero-result loads.
- **F17/F18 — Chats sidebar & Dictionary loading vs empty/error.**
  `ConversationListLayout` ignored `state.chat.status`, showing `"No conversations"`
  during initial loading and repository failures, while `ChatsSideEffects` wiped
  `conversationIds` and reset `status` to `"idle"` on unmount. Similarly,
  `loadDictionary` never updated `state.dictionary.status` (`"idle" | "loading" |
"success" | "error"`), causing `DictionaryPage` to flash `ScrollListPage`'s empty
  state before `listTerms()` resolved. Fix: preserve settled `chat.status === "success"`
  across route exits and background refreshes, render `ConversationListSkeleton` and a
  retryable error state in `ConversationListLayout`, drive `dictionary.status` in
  `loadDictionary`, and wire `DictionaryListSkeleton` + `DictionaryErrorState` into
  `DictionaryPage` while keeping #306's settled empty copy untouched.
- **F7 — style-file, multi-line, and route-shell token drift.**
  `common/typography-with-more.styles.ts`, `common/ElasticSlider.tsx`,
  `common/ListTile.tsx`, `dashboard/DashboardPage.tsx`, and 20 other surfaces hardcoded
  `150ms`/`120ms`/`160ms`/`90ms`/`0.24s` timings. Fix: extend the motion-token guard
  (`motion-token-coverage.test.ts`) to style `.ts` files and multi-line CSS
  `transition` declarations, and route every product transition through `cssTransition`
  and `duration.*`.
- **F19/F20 — Reduced-motion gaps in shimmer, border pulse, and onboarding entrances.**
  `chats/ChatMessageContent.tsx` (`ThinkingMessage`), `onboarding/TutorialForm.tsx`
  (`tutorialFieldSx` border pulse and right-pane entrance), and
  `onboarding/UnlockedProForm.tsx` (10 staggered transforms and a `0.8s` delay on the
  `Continue` button) lacked reduced-motion guards. Fix: add `reducedMotionQuery` static
  fallbacks (`role="status"` on `ThinkingMessage`) and `useReducedMotion()` guards so
  reduced motion suppresses nonessential movement and never delays action access.
- **F21/F22 — Accessible names, keyboard operability, and non-hover affordances.**
  `home/GettingStartedList.tsx` rendered `"Skip"` as a non-button `Typography` span and
  `{completed} of {total}` without `tabular-nums`; `settings/OpenRouterModelPicker.tsx`
  hid its favorite `<IconButton>` on non-hover pointers and omitted `aria-label` on
  icon-only controls alongside `OpenRouterProviderRouting.tsx`, `ApiKeyList.tsx`,
  `StylingDialog.tsx`, and `ToneSelect.tsx`. Fix: convert `"Skip"` to `component="button"`
  with `:focus-visible`, add `tabular-nums`, expose the favorite star on
  `useNoHoverPointer()`, and supply localized `aria-label`s across all 10 locales.
- **F23/F24 — Writing Styles (`ManualStylingLayout` & `AppStylingLayout`) loading, error, and ghost-row states.**
  `tones.state.ts` lacked `status` and `appTargetsStatus` fields; before `loadTones()`
  settled, `ManualStylingLayout` rendered a nameless ghost `<ManualStylingRow id="default" />`
  with empty title/subtitle and Edit/Delete actions (or `"No styles yet"` on failure),
  while `AppStylingLayout` only called `loadTones()` on mount and flashed the `"How it
works"` empty state before `loadAppTargets()` settled. Fix: track `tones.status` and
  `tones.appTargetsStatus` in `loadTones()` and `loadAppTargets()`, filter unresolved
  ghost IDs in `ManualStylingLayout`, wire `ManualStylingListSkeleton` /
  `AppStylingListSkeleton` and `ListLoadErrorState` into `ScrollListPage`, and add
  stable `key`s to `StylingSubtitle` interpolated elements.
- **F25/F26 — Keyboard Shortcuts dialog & API key list initial loading vs error.**
  `ShortcutsDialog.tsx` rendered platform default bindings when `hotkeysStatus === "idle"`
  or `"error"` (unlike `QuickShortcutsCard.tsx`) and collapsed to a centered 24px
  `CircularProgress` when `hotkeysStatus === "loading"`; `ApiKeyList.tsx` flashed `"No
API keys yet"` while `apiKeysStatus === "idle"`. Fix: render a 5-row
  `ShortcutsDialogSkeleton` for `"idle" | "loading"` and a retryable error state for
  `"error"` in `ShortcutsDialog.tsx`, and include `status === "idle"` in
  `ApiKeyList.tsx`'s `shouldShowLoading` (`role="status"`, `aria-busy="true"`).
- **F27/F28 — OpenRouter provider routing, local model probes, and style preview status.**
  `OpenRouterProviderRouting.tsx` rendered its `"Advanced Routing"` header as a
  non-button `<Box>` without `aria-expanded` and rendered nothing when
  `openRouterProvidersStatus` was `"loading"` or `"error"`; `OllamaModelPicker.tsx`,
  `OpenAICompatibleModelPicker.tsx`, `TonePreviewPanel.tsx`, and `ToneCreateReview.tsx`
  lacked `role="status"` / `role="alert"` / `aria-busy` on their async probe and preview
  indicators. Fix: convert the routing header to `component="button"` with
  `aria-expanded` and `:focus-visible`, add a skeleton and retryable error row for
  OpenRouter providers, and add `role="status"`, `role="alert"`, and `aria-busy` to
  model probes and style previews.
- **F29/F30 — Onboarding `BouncyTooltip` reduced-motion guard and Preview native pill parity.**
  `onboarding/BouncyTooltip.tsx` hardcoded `0.25s ease-out` / `0.2s ease-in` and still
  ran vertical `translateY` animations under `prefers-reduced-motion: reduce`;
  `apps/preview/src/recreated/native-pill.tsx` lagged `packages/rust_pill_shared` on
  expand stiffness (`200` vs `320`), idle hover label alpha (`1.0` vs `0.55`), and the
  feathered contrast scrim behind loading `stage_text`. Fix: route `BouncyTooltip`
  through `duration.enter` / `duration.exit` / `cssEase` and suppress keyframe motion
  under `prefersReducedMotion`, and sync `native-pill.tsx` + `specs/native-pill.md`
  with `rust_pill_shared`.
- **F31 — Chat conversation message loading/error/empty states and local-data-clear stale-read guards.**
  `chats/ConversationLayout.tsx` flashed `"No messages yet"` and starter chips while
  `loadChatMessages(conversationId)` was in flight or had failed, and `loadDailyActivity()`
  (`HomeSideEffects.tsx`), `loadConversations()`, and `loadChatMessages()` (`chat.actions.ts`)
  could commit stale reads across a local-data clear. Fix: track
  `messageLoadStatusByConversationId` in `chat.state.ts` and `chat.actions.ts`, preserve
  settled statuses across route revisits in `ChatsSideEffects.tsx`, render
  `ConversationMessagesSkeleton` while `"loading"` and `ListLoadErrorState` on `"error"`,
  and guard `loadDailyActivity`, `loadConversations`, and `loadChatMessages` with
  `getLocalDataClearGeneration()` / `isLocalDataClearRequested()`.
- **F32 — `OpenRouterModelPicker` keyboard operability, height-matched skeleton, and error retry.**
  `settings/OpenRouterModelPicker.tsx` rendered its collapsed trigger as a non-button
  `<Paper>` and `ModelRow` as a non-focusable `<Box>`, collapsed from 320px to a short
  centered spinner while loading, and provided no retry action on `"error"`. Fix: convert
  the collapsed trigger to `<Paper component="button" type="button" aria-expanded="false">`,
  make `ModelRow` keyboard-operable (`role="option"`, `tabIndex={0}`, `aria-selected`,
  `Enter`/`Space`, focus-revealed favorite button), replace the spinner with a 320px
  `OpenRouterModelListSkeleton`, and add a retryable `role="alert"` error state.
- **F33/F34 — `StyleHotkeysDialog` & `ChangelogDialog` content-shaped skeletons, `UpdateDialog` tabular progress, and `LoadingApp` accessible name.**
  `settings/StyleHotkeysDialog.tsx` rendered an empty dialog with an enabled `"Save"`
  button before tones/hotkeys loaded or when loading failed; `root/ChangelogDialog.tsx`
  rendered a bare 18px `CircularProgress` and flashed loading over already-loaded release
  notes on reopen; `root/UpdateDialog.tsx` rendered byte/percentage progress without
  `tabular-nums` or `role="status"`; `root/LoadingApp.tsx` omitted an `aria-label` on
  `DotMatrixLoader`. Fix: add `StyleHotkeysDialogSkeleton` and a retryable error alert
  with disabled `"Save"`, add `ChangelogDialogSkeleton` while preserving cached entries
  on reopen, add `fontVariantNumeric: "tabular-nums"` and `role="status"` to
  `UpdateProgress`, and supply a localized `aria-label` in `LoadingApp.tsx`.
- **F35 — Busy-button feedback (`BusyButtonLabel` & `aria-busy`) and in-flight guards across dialogs and Composer.**
  `composer/ComposerPage.tsx` replaced `"Apply"` with a bare `CircularProgress` and
  omitted `aria-pressed` on the voice instruction toggle, `role="alert"` on `editError`,
  and `tabular-nums` on word counts; `tones/ToneEditActions.tsx`,
  `settings/DiagnosticsDialog.tsx`, and `settings/ChangePasswordDialog.tsx` lacked
  `BusyButtonLabel` / `aria-busy` (and `ChangePasswordDialog.tsx` lacked an in-flight
  guard); `root/UpdateDialog.tsx`, `settings/UpdateSettingSection.tsx`,
  `transcriptions/TranscriptionDetailsDialog.tsx`, and
  `migration/voquill-migration-copy.tsx` swapped button icons with `CircularProgress`
  without `aria-busy`. Fix: standardize on `BusyButtonLabel`, `aria-busy`, `aria-pressed`,
  `role="alert"`, `tabular-nums`, and in-flight guards across all affected controls.
- **F36/F37 — Reduced-motion guards (`VectorField`, `AudioWaveform`, `Collapse`) and Preview slice parity.**
  `welcome/VectorField.tsx` ran an infinite `requestAnimationFrame` canvas loop even under
  `prefers-reduced-motion: reduce`; `common/AudioWaveform.tsx` advanced wave phase
  horizontally under reduced motion; `login/LoginForm.tsx`, `chats/ChatMessageParts.tsx`,
  and `settings/OpenRouterProviderRouting.tsx` animated `<Collapse>` under reduced motion;
  `onboarding/MicCheckForm.tsx` left action buttons enabled while `"stopping"`; and
  `apps/preview/src/recreated/{audio-player-pill.tsx,slices.tsx}` lagged desktop on
  `AudioPlaybackButton`, `AudioWaveformBars`, `role="slider"`, `aria-label="Edit style"`,
  and `aria-busy`. Fix: gate `VectorField`, `AudioWaveform` phase advance, and `<Collapse>`
  timeouts on `reducedMotionQuery`, disable `MicCheckForm` actions while `"stopping"`, and
  sync the Preview slices and generated spec (`apps/preview/specs/audio-player-pill.md`).

## Product-wide loading and progress inventory

| Surface                                   | Component / Module                                                                                                                                                  | Loading / Progress Pattern                                                                                                                                                    | Trigger Condition                                                                                        | Error / Settled Fallback                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| App boot shell                            | `root/LoadingApp.tsx`, `common/DotMatrixLoader.tsx`                                                                                                                 | Centered brand glyph + `DotMatrixLoader` (`role="status"`, localized `aria-label="Loading"`, static grid under reduced motion)                                                | `settings.loading === true` during initial SQLite / store bootstrap in `Root.tsx`                        | Hands off to routed shell or onboarding once `settings.loading` clears                                                  |
| History page                              | `transcriptions/TranscriptionsPage.tsx`, `transcriptions/HistoryListSkeleton.tsx`, `common/ScrollListPage.tsx`                                                      | 3-row content-shaped `HistoryListSkeleton` (`role="status"`, `aria-busy="true"`) matching `TranscriptionRow`                                                                  | `transcriptions.status === "idle" \| "loading"` with `transcriptionIds.length === 0`                     | `ListLoadErrorState` (`role="alert"`) + Retry when `status === "error"`; settled empty copy when `status === "success"` |
| History row actions & details             | `transcriptions/TranscriptRow.tsx`, `transcriptions/TranscriptionDetailsDialog.tsx`, `transcriptions/AudioPlaybackButton.tsx`                                       | Inline `CircularProgress` (`size={14}`) with `aria-busy` on Retranscribe / Repolish / Play buttons                                                                            | `retranscribingIds[id]`, `repolishingIds[id]`, or audio blob loading in flight                           | Restores action icon + localized status / error snackbar                                                                |
| Home — Recent transcriptions              | `home/HomeRecentTranscriptions.tsx`, `transcriptions/HistoryListSkeleton.tsx`                                                                                       | 2-row `HistoryListSkeleton` inside the Home card container                                                                                                                    | `transcriptions.status === "idle" \| "loading"` with `recentTranscriptions.length === 0`                 | `ListLoadErrorState` + Retry on `"error"`; hidden when settled with 0 rows                                              |
| Home — Activity heatmap                   | `home/ActivityHeatmap.tsx`, `home/HomeSideEffects.tsx`                                                                                                              | Static 52-week heatmap grid with `tabular-nums` stats header                                                                                                                  | Hydrated by `HomeSideEffects` (`home.dailyActivityStatus`, guarded by `getLocalDataClearGeneration()`)   | Preserves settled activity on transient refresh failure                                                                 |
| Chats — Sidebar list                      | `chats/ConversationListLayout.tsx`                                                                                                                                  | 4-row `ConversationListSkeleton` (`role="status"`, `aria-busy="true"`)                                                                                                        | `chat.status === "idle" \| "loading"` with `conversationIds.length === 0`                                | `ListLoadErrorState` + Retry on `"error"`; settled empty copy on `"success"`                                            |
| Chats — Active thread messages            | `chats/ConversationLayout.tsx`, `chats/ChatsSideEffects.tsx`                                                                                                        | 3-bubble `ConversationMessagesSkeleton` (`role="status"`, `aria-busy="true"`)                                                                                                 | `chat.messagesStatusByConversationId[activeId] === "idle" \| "loading"` while `messages.length === 0`    | `ListLoadErrorState` + Retry on `"error"`; settled thread or empty prompt state                                         |
| Chats — Streaming assistant turn          | `chats/ChatMessageContent.tsx`, `chats/ChatMessageParts.tsx`                                                                                                        | `ThinkingMessage` (`role="status"`, text shimmer or static `text.secondary` under reduced motion) + collapsible `ReasoningPart` (`Collapse` timeout `0` under reduced motion) | Assistant message streaming before first text token arrives (`isStreaming && !hasContent`)               | Transitions into streamed markdown + tool step cards                                                                    |
| Dictionary page                           | `dictionary/DictionaryPage.tsx`, `actions/dictionary.actions.ts`                                                                                                    | 4-row `DictionaryListSkeleton` (`role="status"`, `aria-busy="true"`)                                                                                                          | `dictionary.status === "idle" \| "loading"` with `termIds.length === 0`                                  | `ListLoadErrorState` + Retry on `"error"`; `#306` settled empty state on `"success"`                                    |
| Writing Styles — Manual & App             | `styling/ManualStylingLayout.tsx`, `styling/AppStylingLayout.tsx`                                                                                                   | `StyleCardsSkeleton` (3 cards) and `AppTargetsSkeleton` (3 rows) (`role="status"`, `aria-busy="true"`)                                                                        | `tones.status` or `appTargets.status` in `"idle" \| "loading"` when list is empty                        | `ListLoadErrorState` + Retry on `"error"`; settled cards/rows on `"success"`                                            |
| Writing Styles — Preview & CRUD           | `tones/TonePreviewPanel.tsx`, `tones/ToneCreateReview.tsx`, `tones/ToneEditActions.tsx`                                                                             | `TonePreviewStatus` (`role="status"` / `role="alert"`) + `BusyButtonLabel` (`aria-busy`) on Save / Generate / Delete                                                          | `previewLoading`, `isGenerating`, `saving`, or `deleting` in flight                                      | Inline error alert with Retry or settled preview diff                                                                   |
| Settings — Keyboard Shortcuts             | `settings/ShortcutsDialog.tsx`                                                                                                                                      | 4-row `ShortcutsDialogSkeleton` (`role="status"`, `aria-busy="true"`)                                                                                                         | `settings.hotkeysStatus === "idle" \| "loading"` when dialog opens                                       | `ListLoadErrorState` + Retry on `"error"`; interactive shortcut rows on `"success"`                                     |
| Settings — Style Shortcuts                | `settings/StyleHotkeysDialog.tsx`                                                                                                                                   | 4-row `StyleHotkeysDialogSkeleton` (`role="status"`, `aria-busy="true"`) + `BusyButtonLabel` on Save                                                                          | `tones.status` or `settings.hotkeysStatus` loading when dialog opens; `isSaving` on submit               | `ListLoadErrorState` + Retry on `"error"`; preserves user-edited rows across background updates                         |
| Settings — API Keys                       | `settings/ApiKeyList.tsx`                                                                                                                                           | 2-row `ApiKeyListSkeleton` (`role="status"`, `aria-busy="true"`)                                                                                                              | `settings.apiKeysStatus === "loading"` with no keys in store                                             | `ListLoadErrorState` + Retry on `"error"`; key list or empty state on `"success"`                                       |
| Settings — OpenRouter models & providers  | `settings/OpenRouterModelPicker.tsx`, `settings/OpenRouterProviderRouting.tsx`                                                                                      | `ModelCatalogSkeleton` (`role="status"`, `aria-busy="true"`) in popover; `ProviderRoutingSkeleton` (2 pills) in routing card                                                  | `catalogStatus === "loading"` with empty model/provider list                                             | `role="alert"` + Retry button on `"error"`; virtualized model list / provider chips on `"success"`                      |
| Settings — Local & custom models          | `settings/AITranscriptionConfiguration.tsx`, `settings/OllamaModelPicker.tsx`, `settings/OpenAICompatibleModelPicker.tsx`, `settings/FreeSoloModelAutocomplete.tsx` | Determinate download `LinearProgress` (`tabular-nums` %) or `BusyButtonLabel` (`aria-busy`) on Download / Delete / Refresh                                                    | Local Whisper model download/delete or Ollama / OpenAI-compatible model refresh in flight                | Settled model badge or inline error notice                                                                              |
| Settings — Diagnostics, Password, Updates | `settings/DiagnosticsDialog.tsx`, `settings/ChangePasswordDialog.tsx`, `settings/UpdateSettingSection.tsx`, `root/UpdateDialog.tsx`                                 | `BusyButtonLabel` (`aria-busy`) on Export / Update Password / Check for Updates; determinate `LinearProgress` (`tabular-nums`) during update download                         | Export, password change, update check, or update download in flight                                      | Toast notification or settled version status                                                                            |
| Changelog dialog                          | `root/ChangelogDialog.tsx`                                                                                                                                          | 2-release `ChangelogDialogSkeleton` (`role="status"`, `aria-busy="true"`)                                                                                                     | Initial `getReleases()` fetch when `releases.length === 0` (cached across reopen)                        | `role="alert"` + Retry when fetch fails with no cached releases                                                         |
| Composer, Onboarding & Migration          | `composer/ComposerPage.tsx`, `onboarding/MicCheckForm.tsx`, `migration/voquill-migration-copy.tsx`                                                                  | `BusyButtonLabel` (`aria-busy`) on Run / Polish / Copy; disabled controls while `"stopping"` in mic check                                                                     | Prompt execution, polish pass, migration copy, or microphone stop in flight                              | Inline `role="alert"` on error or settled output                                                                        |
| Native recording & audio pills            | `packages/rust_pill_shared`, `apps/preview/src/recreated/{native-pill.tsx,audio-player-pill.tsx}`                                                                   | Spring-physics morphing pill (`processing` sweep, `tts` / `play` bars, `ask_mode` / `error` / `cancelled` badges)                                                             | Native dictation lifecycle (`hidden` -> `idle` -> `recording` -> `processing` -> `done`) or TTS playback | Collapses to `idle` / `hidden` or displays `error` / `cancelled` state                                                  |

## Verification approach

Each fix is checked against the principle it implements: focused unit tests, the
desktop lint/type/ui-lint gates, and before/after dark+light captures with reduced
motion emulated. Loading-state changes additionally capture the initial-load frame
(skeleton, not empty) and the settled frame, per #406 §9 and the NN/g decision rules.

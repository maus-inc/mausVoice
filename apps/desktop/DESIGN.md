# DESIGN.md

Durable visual decisions for the mausVoice desktop app. This is an **existing, established world** (an Operate-mode tool). Refine, preserve; do not replace.

## Surface ladder (light / dark)

Tokens live in `src/styles/palette.ts` and are wired into `src/theme.ts` (`palette` colorSchemes). 4-step elevation driven by luminance, not shadow. **Never hand-type a surface, hairline or shadow colour at a call site. Import the token.**

Light uses a neutral **silver-white** ladder. Dark retains its neutral **onyx** ladder. General application surfaces must not use cream or beige; semantic colours such as the activity heatmap remain separate.

| Tier              | Light (silver-white) | Dark (onyx) |
| ----------------- | -------------------- | ----------- |
| level0 background | `#F3F4F6`            | `#0C0C0D`   |
| level1 surface    | `#FFFFFF`            | `#161617`   |
| level2 raised     | `#E9EBEE`            | `#1F1F21`   |
| level3 elevated   | `#DADDE1`            | `#2A2A2C`   |

- Light level1 is crisp white against the neutral canvas. Keep the remaining light tiers distinct and avoid pure black text. Light hairlines and shadows use neutral `ink(α)` = `rgba(28,29,32,α)`; dark tints use `highlight(α)` / `onDark(α)`.
- **Borders over shadows.** Cards/surfaces separated by 1px translucent hairlines. Use `hairline.light(α)` / `hairline.dark(α)` from `styles/shadows.ts` (typically 0.04-0.08; stronger on active controls). Elevation shadows (`premiumSurface`) only on layered/floating surfaces (cards, hover), not every face.
- `premiumSurface` = `insetRim` (2px inner top highlight, emboss) + multi‑stop soft drop shadow; distinct rest/hover/active/selected. This is the "machined keycap" treatment (Raycast class). `insetRim` is exported separately so a surface that has to read as a different _plane_ can borrow the rim without also borrowing the lift. Settings groups use the resting surface in each scheme, with their hairlines and destructive tint intact. Individual rows keep their existing interaction states rather than lifting the whole group.
- A settings group takes that resting surface on a page. Inside a floating surface it does not. A dialog already carries `premiumSurface.hover`, its hairline and the scrim, so a group in it draws the dialog's own paper face, the same hairline and no rim or cast (`settingsCardFlatSx`). The nested lift put two light sources in one picture, which is what made the local style panel read as keycaps resting on a keycap.
- Backdrop-filtered chrome uses `surfaceAlpha(tier, α)` so the translucent face can never drift from its opaque tier.

## Color (restrained, one accent)

- `primary` = neutral near-black charcoal in light (`inkSolid.base` `#1C1D20`), `#FFFFFF` in dark (white CTA is the primary).
- Chrome accent is **silver/ink** (`accent` in `palette.ts`: `#444850` / `#C4C0B8`) for focus rings, selection wash, sliders. Never hue-blue.
- Switches/toggles: grey track + black (light) / chalk (dark) thumb — not the silver accent and not blue.
- `gold` is a reward/secondary class only (inactive feature); `error.main` for destructive only.
- Status vocabulary must be semantic; never color-only.

## Typography

- **One family** for product UI: `uiFont = "Satoshi", system-ui`. Display face `TAN-PARADISO` only for the logo wordmark and welcome/name, never in body/settings.
- Scale is tight Operate: display/hint/title/body/label. No exaggerated contrast. Body measure target 65-75ch for prose; dense UI can run narrower.
- `tabular-nums` applied globally. Stable digit width across dates, timers, WPM, and metrics prevents side-by-side width jitter.
- General rail sidebars ~224–240px, icon 22px, dense rows 32–36px. Settings is the responsive exception: at a 680px content-container width, its rail is 208px, leaving a 416px reading column after the 24px inset and 32px gap; below that, its navigation wraps above the content.

## Shape / spacing

- Border radius 14 for cards; controls handled via MUI components symmetric. Keep consistent. Don't mix pill/soft/hard per component.
- 4px base spacing rhythm; generous separation around content, compact inside rows.

## Home analytics

- The daily-word heatmap uses warm ember intensity ramps in `styles/palette.ts`, matching the Home reference. Its cell and grid dimensions live in `styles/activity-heatmap.ts`. It is a compact, Monday-first 53-week calendar in the Home flow, not a separate side panel. Its legend, per-day tooltips, aggregate summary, and screen-reader list expose the counts without relying on color alone. Empty and future days use distinct styling. Dated cells get a 150ms transform-only scale and outline on hover-capable fine pointers; touch has no hover state, and reduced-motion users get no scale animation. Cells are informational rather than controls, so the metric cards gain no decorative hover, focus, or entrance motion. The one count-change motion is the odometer roll that communicates a changed value (issue #392); it runs only when the stored value changes, and the cards are still at rest otherwise.
- On wide desktop windows, the Home overview places the heatmap between two vertical metric stacks. Smaller windows put the metrics in two columns above the heatmap. The dashboard uses the available routed canvas without adding a shell-side panel or a duplicate hotkey card.

## Motion

- Settings/deleted: 120–180ms ease‑out, exponential absorb. No **bounce** (damping < 20) except the Home odometer wheel, which travels on the Bencho overshoot curve (`odometerWheelEase`) so its stop reads as a detent; snappy springs (damping ≥ 28) sanctioned for shared-layout indicators only. Reduced-motion honored everywhere (global kill-switch in `theme.ts`); keyboard‑invoked actions never animate.
- The pill is height/native channel; movement conveys state (recording, transcribing, done) not choreography.

## Micro-interactions / states

- Everything interactive: default/hover/focus‑visible/active/disabled/loading. Press feedback `scale(0.97)` (or inset press).
- Focus rings are designed, brand‑tinted, 2px offset 2.
- Outlined inputs are the exception: they signal focus with the 2px charcoal border swap at the field's own radius, not a ring. That swap is the sanctioned treatment; it reads as the app's machined chrome. Do not replace it with a ring or a thinner hairline.

## Themed browser surfaces

- selection, caret, scrollbar, and focus-visible themed from palette (the "built, not assembled" floor).

## Anti-patterns

- Side-stripe borders >1px; gradient text; decorative glass; `transition-all`; pure black text or flattened surface tiers; lucide-only generic icon (once stroke); ceil matching radius; drop-shadowed in-flow cards; icon tiles behind neutral glyphs; arrows on secondary actions. See `craft-floor`.
- Native endonyms in pickers for scripts the font stack cannot render (tofu). Outside Latin/Cyrillic coverage, menus fall back to English exonyms.
- Emoji‑as‑icons. No.

## Mandatory process for UI work

Every change that touches `apps/desktop` or `apps/preview` UI runs this before the first edit. Small polish is not exempt; the generic defaults slip in on the one-line edits.

1. **Load the world.** Read this file and the design-system baseline (`docs/design-system-baseline.md`) fully into context.
2. **Load the skill sets.** The design skill sets named in the AGENTS.md skill index, currently impeccable, antislopui and stageshow, including each set's floor or bans document (`craft-floor.md` for impeccable, `references/craft.md` for stageshow), immediately before the edit. Fetch them from their upstream sources when not vendored; stageshow is vendored at `.agents/skills/stageshow/`.
   Stageshow is binding for every change that touches any form of UI in any file, with no size exemption: a component, a token, a pill glyph in Rust, an installer page, a docs page, the marketing `index.html`, a README screenshot, an SVG, an i18n string, a GIF on a pull request. For the product itself take its judgment (`craft.md`, the `motion.md` sections on changing text and on things that appear and leave, the `verify.md` You see / You do table) and never its kit or its tokens; this file's values win. For anything that depicts the product (docs, marketing, README, prototypes, captures) run its seven-step workflow, film with `film.mjs --gate` from a `/tmp` copy, and ship `REHEARSAL.md` beside the figure. Name the mode, a rule id (a `framing.md` rule number, one of its five failures, or a film line such as `fat row:`) and the frames or states you looked at. The full mapping and the recorded conflicts are in `engineering/design-skills.md`, section `Stageshow on every UI touch`.
3. **Recon spree.** Gather current references for the component at hand from premium design sources and comparable shipped product UI (Dribbble, Pinterest, Attio/Linear-class pickers and the like), and pull the before/after QA-artifact screenshots for the touched surface.
4. **Weigh, then ship.** Measure every radius, slope, density, state, and label against the gathered references and this file. The committed world wins over habit.
5. **Cite.** The PR description lists the references consulted. A UI diff without them is not reviewable.

## Window surfaces

The window is a flat canvas with two chrome surfaces on it. The routed content area carries no fill, border, radius or cast of its own, so a page change is a page change and never a frame change. Only the title bar and the navigation rail paint a material, and both use `chromeWash` from `palette.ts` so they cannot be retuned into a visible step where they meet.

- The content area stays flat. A panel behind the routed page splits the window into compartments, and the rounded corner and cast that separate the compartments then read as the point of the layout. If a page needs a card inside itself, that card belongs to the page, not to the shell.
- The title bar and the rail are **not contiguous**. The page header sits between them, and `PageLayout` plus the rail's own padding put roughly 50px of canvas between the bar's bottom edge and the rail's top. Do not describe them as one L-shaped surface; they read as two pieces of the same material with a gap, and closing that gap is a layout change, not a token change.
- The title bar does **not** cast downward. `titleBarShadow` is a single inset bottom rim and nothing else. A shadow thrown straight down out of the bar reads as the bar hovering over the page, which is the opposite of how the window sits.
- The bar is also far more transparent than it used to be. `chromeWash` runs from 0.7 alpha down to 0.35 in light, and from 0.55 to 0.2 in dark, against the 0.88 and 0.92 fills the bar carried before. That is deliberate, and it is why the only thing separating the bar from the page is its bottom hairline. Read a see-through bar as the design, not as a bug.
- `raisedEdge` casts the rail onto the canvas beside it. It is skewed sideways on purpose: a symmetrical shadow makes a rail look like it is hovering in the middle of the window.
- In dark, that cast does almost nothing. A near-black canvas swallows a black shadow, so the rail separates on its hairline and on the wash being one tier lighter than `level0`. If dark separation ever reads as too weak, raise the wash alpha before reaching for a stronger shadow.
- The rail is flush against the window's left edge, square there and rounded on its right. It draws a hairline only on that right edge: the other three run into the window frame or into bare canvas, where a 1px line has nothing to separate.
- Corner radius 16 for the rail and 14 for cards inside it. Caption cells have no radius at all; they are full-height squares against the window edge.

## Scrolling

The window does not scroll. The document clips itself in `MuiCssBaseline`, `AppViewport` is the one viewport-sized box, and each route owns the scroll its content needs. A route that lacks room opens a pane with `overflow-y: auto` on a box that is already constrained, never the document. `PageLayout`'s body is that pane for the pre-dashboard pages, the dashboard rail and content pane each own one, and the composer window's shell owns the composer's.

- One scrollbar per direction. A second one means a pane is competing with the window, and the fix belongs in that pane's height chain, not in a global scrollbar rule.
- `AppViewport` takes `height: 100%` and `width: 100%` from the baseline chain rather than `100dvh` and `100vw`. A viewport unit is sized as if no scrollbar exists (`css-values-4`), so it overflows the moment a pane's scrollbar appears.
- Sighted-silent content imports `visuallyHidden` from `styles/a11y.ts`. It pins the clipped box to `top` and `left`, because an unpinned box keeps its static position, and the last pixel of that position is what made the document scroll (issue #366).
- The scroll position belongs to the pane. Switching routes resets the incoming pane, and the rail keeps its own position, so one scroll never moves another surface.
- A page that scrolls keeps its name in view with `CollapsingHeaderPage`. The page opens the pane, the caption band is the pane's first child and the only sticky thing in it, and the title shrinks from `h4` to `h5` as the page scrolls under it. The band's lower edge is soft: a `HEADER_EDGE_HEIGHT` strip of the band's own surface dissolves downward over a blurred backdrop, and the surface gives up opacity as it descends, which is what lets the blur reach the screen instead of being painted over. It carries the same grain tile in both themes, and its strength follows the pane's scroll offset so the top of the page shows nothing. The pane's `scroll-padding-top` is the band plus that strip, so keyboard focus never stops underneath either. Settings, Help and every list page open their own pane. Home alone keeps the dashboard shell's content box as its scroller, by choice, and that box is no other page's scroller. Home's greeting is a sticky band inside that box and carries the same soft edge, from the same component, with its scroll inset written on that box while Home is mounted.

## Window controls

The three caption cells sit flush against each other and against the window's right edge, each a square as tall as the bar. `titleBarGeometry.ts` holds that geometry and the resize grips read the same module, so the cluster and the grips cannot disagree. The approved Windows reference fixes the layout: no gap between cells, no inset from the edge, no rounding, so a hover fill reaches the window edge and the cluster reads as part of the chrome.

- Only Windows paints cells. macOS keeps the operating system's traffic lights over a reserved leading inset, and Linux hands the frame to the desktop environment, so neither bar draws window controls.
- Hover and press fill the whole cell. Minimize and maximize take the neutral wash from `captionButtonHover` and `captionButtonActive` in `palette.ts`. Close takes the platform red from `captionCloseHover` with a white glyph, which is what the reference draws and what the native Windows close button does. The window still intercepts `CloseRequested` and hides to tray, so the red is the platform's own language and not a claim that closing discards data.
- Cells rest transparent, with the glyph at `captionButtonGlyph` and the focus dim on the wrapper. A hovered cell on an unfocused window renders at the focus dim, not at full.
- Transitions read `var(--duration-fast)`, so the cluster follows the chrome clock and drops to 1ms under `prefers-reduced-motion`.
- No transform is animated. A scaled glyph is resampled, and resampling is what makes a 2px stroke look soft at the moment it moves.
- Glyphs are SVG paths in `CaptionGlyphs.tsx` rather than icon components, because the 16px box, the 2px stroke and the whole-pixel edges are what keep them sharp at 100% display scaling. The cross is smaller than the maximize outline, as the reference draws it.
- The maximize glyph is a single wide rounded rectangle in both window states. Swapping to a restore pair mid-gesture reads as a different control, and the pair needs more width than the box it stands for. The accessible name still changes between Maximize and Restore.
- Windows 11 shows the Snap Layouts flyout for the window that answers `WM_NCHITTEST` with `HTMAXBUTTON`. WebView2 answers for the pixels it covers, so `platform::window_chrome` parents a transparent native child window over the maximize cell and returns that code for it. The renderer reports the cell's rectangle through `window_chrome_set_maximize_hit_rect`, because the cell is laid out by the bar's flex row and a second copy of that arithmetic in Rust goes stale as soon as the bar is restyled. While the overlay owns the cell, hover, press and click arrive as events from the overlay instead of as DOM events, which is what `useNativeCaptionButton` bridges.

## Custom chrome

- The `TitleBar` is the app's header at 40px, with all geometry in `titleBarGeometry.ts`. It is frameless only on Windows, where it also carries the drag surface and the window controls. `tauri.macos.conf.json` sets `titleBarStyle: Overlay` so AppKit draws the traffic lights over the bar's leading inset, and `tauri.linux.conf.json` turns decorations back on so the desktop environment draws the frame.
- The renderer never paints traffic lights. `MAC_TRAFFIC_LIGHT_INSET` reserves the space for the native ones and mirrors `trafficLightPosition` in `tauri.macos.conf.json`, and `scripts/ci/tauri-window-config.test.mjs` fails if the two drift apart. The inset is wider than the three native lights so the theme toggle never lands underneath one.
- The close cell takes the red hover and a white glyph, as described under window controls. The main window intercepts `CloseRequested` and hides to tray, so the red is the platform's own close-button language rather than a claim that data is discarded.
- `decorations: false` on Windows also removes the OS resize border, so `WindowResizeHandles` supplies eight invisible edge/corner grips that hand the gesture back to the window manager. The East strip starts at `CORNER` from the top, so the whole right edge resizes alongside the caption cells, and NorthEast is a `CORNER` by `CORNER` square over the close cell's corner, so a diagonal drag from the corner works instead of sliding along a 4px strip.
- The main window's `minWidth` stays at 800 logical pixels, and that limit is the reason Snap Layouts is only available for zones at least that wide. Microsoft asks for a minimum of at most 500 effective pixels so the narrower zones accept the window, and this shell cannot go there yet: `apps/desktop/src/components/dashboard/DashboardPage.tsx` hides the sidebar below MUI's `sm` breakpoint and nothing replaces it, so a 500 pixel window would have no way to reach Settings. The renderer does hold at 500 and 330 in both themes, so the missing piece is a compact navigation surface rather than the content layout. `scripts/ci/tauri-window-config.test.mjs` and `apps/desktop/src/tauri-conf.test.ts` both fail below 600, and the second one also fails if the wordmark would hide at the shipped minimum. Do not claim full Snap Layout compatibility while the minimum is above 500.
- Every window command used by the chrome (`start-dragging`, `start-resize-dragging`, `minimize`, `maximize`, `unmaximize`, `close`) must be listed in `src-tauri/capabilities/default.json`; `core:window:default` grants none of them and the controls fail silently without them.
- The three cells label themselves with the platform's own tooltip, and on Windows 11 the maximize cell cannot: the native overlay that shows the Snap Layouts flyout owns the pointer, so the cell opens a MUI tooltip from the overlay's hover event instead. The other two cells keep the `title` attribute.
- Chrome glyphs are the SVG paths in `CaptionGlyphs.tsx`. They do not morph: a window control that animates between two shapes reads as an unfinished gesture while the window is moving.
- Known Tauri limitation: with `decorations: false` the window cannot be dragged while unfocused (`tauri-apps/tauri#4316`). It applies to Windows, which is now the only platform that ships frameless.

## Toasts

- sonner, bottom-right, themed via GlobalStyles bridge (`SonnerToaster.tsx`).
- Destructive actions ship UNDO. Max 4 visible; group repeats.

## Tips & inline notifications

Onboarding tips are quiet notification cards that float in the app's toast
corner, not banners anchored to a page and not plain rows either. A live tip
renders in the bottom-right tip stack (`components/onboarding/TipToaster.tsx`),
the same corner the Sonner toasts occupy, and shows only on the route the
feature lives on (`ONBOARDING_TIPS.href`) until dismissed. The Help page keeps
the in-flow listing of all five (`components/onboarding/TipCard.tsx`'s
`TipCardFrame`), dimmed for the dismissed, each with a "Show again" control in
place of a dismiss.

Why the corner and not the page. A tip anchored at the top of a page reads as
a banner pinned over the content. It competes with the page's own heading and
forces the reader to scroll around it to use the page. A nudge that can be
dismissed belongs with the other dismissible things, in the corner, out of the
reading path.

This design went through two revisions before this one. The first put tips
inline on the page as flat Linear-style rows; the owner judged that pattern
too easy to mistake for page content worth reading closely. The second moved
the row into the toast corner (the stack, the route gating, and the
`tip-actions` registry below all date from that revision and still stand).
The owner's own Paper.design board then asked for a feature-announcement
card for the live tip specifically. That card adds a header image on top of
the icon-title-body block, replacing the bare-glyph row the toast and the
Help listing had shared until now. This revision gives the live card that face
while keeping every toast-corner mechanic the second revision already proved.
The reference for the stack and the corner is Linear, Vercel, and Raycast,
which all float transient messages in a corner rather than in the content
flow. The reference for the card face is the owner's Paper.design board and
Attio's popover and picker work at `dribbble.com/shots/14651427`, both
restrained floating-card geometry with a header strip over a body. Each
choice below names what it rules out.

- **One stack, one corner, aligned with the toasts.** The tip stack anchors at
  `right: 16px; bottom: 16px`, fixed, and every card holds the Sonner toast
  column width (356px) so the two stacks line up in the corner. Live tips sit
  under the transient toasts and the MUI overlays (`z-index: 1100`): a
  confirmation toast may sit on a tip for a few seconds, a tip must never sit
  on a toast. A tip is never anchored in the page flow, and there is no second
  corner.
- **The page reserves the stack's height.** A tip floats over the page by
  design, so the page has to be able to move its own content out from under
  it. The stack publishes its measured height, plus the corner offset and the
  8px clearance gap, as `--tip-stack-inset` (`styles/tip-stack-inset.ts`), and
  a scrolling pane pads its end by that amount. The published value is the
  measured size plus the gap, not the literal top-edge distance. Without the reservation the last rows of a page
  whose content already fits stay beneath the card, and nothing the person can
  do scrolls them clear.
- **A route with a bottom bar lifts the stack above it.** The chat composer
  is the bottom edge of its route, so it cannot pad its end the way a
  scrolling page does. The bar that owns the composer's bottom padding
  publishes its height, plus the clearance gap, as `--tip-stack-lift`
  (`styles/tip-stack-inset.ts`) and the stack adds that to its corner offset,
  so the composer keeps its send control and the card keeps the same corner
  column instead of covering the one control the route exists for.
- **Pattern-image header on the live card, bare glyph on the listing.** One
  abstract monochrome ink pattern (`assets/tip-toast-pattern.png`), shared by
  all five tips and generated from the app's own ink/onyx/silver tokens
  (`palette.ts`), evokes a voice waveform caught mid-motion, the app's actual
  subject, rather than a stock photo or a per-tip illustration. It sits above
  the icon, title, and body, fades into the card's own `background.paper` face
  at its lower edge (built with `surfaceAlpha` against the same hex the paper
  token resolves to, so the translucent fade and the opaque body can never
  drift apart), and carries the dismiss control in a scrim chip at its
  top-right corner. The icon, title, and one-line body below keep the bare
  16px lucide glyph (stroke 1.9) at `text.secondary` with no tile, the same
  row the Help listing uses. The Help listing stays without the header image.
  The art is the live card's one moment of surprise, not something spent
  again on a list the user opens on purpose.
- **Floating face for the live tip, flat face for the listing.** A live tip
  floats over the page, so its outer card takes the floating-layer material
  the toasts use: a `background.paper` face, a 1px hairline, the standard card
  radius, and the `premiumSurface` lift, with `TipCardFrame` rendered
  transparent and borderless inside it. The Help listing is in flow, so
  `TipCardFrame` carries that flat `level1` face itself, hairline and no cast.
  There the row separates on its luminance step, per the "borders over
  shadows" rule (Raycast states it; Linear's rows carry no cast at all). One
  component supplies the copy, icons, and layout either way; only the face
  around it changes.
- **Type and measure.** `titleSmall` (-0.01em) states the claim. `body2` at
  `text.secondary` supplies the reason. Both cap at 60ch. The decision-relevant
  detail comes first. In-app cards do their job in roughly ten words.
- **One quiet action, one dismiss, now off the row.** Each tip carries at most
  one outlined pill (999) with no arrow. An arrow reads as a marketing CTA,
  and tips are not marketing. Vercel's secondary actions are quiet pills, and
  none carry arrows. More than one primary action makes it a modal, never a
  notification. Where a tip has an in-page action, the handler lives on the
  tip's own route page (the `tip-actions` registry), so the action completes
  the task in place and never dismisses the tip. Dismiss is a bare 16px X at
  `text.secondary`, now a scrim chip over the header image instead of a
  control inline in the row, so the row below stays exactly as quiet as the
  Help listing's.
- **The row itself is the activation target when there is nothing else to
  click.** A tip with no `TIP_LIVE_ACTIONS` entry has only the 24px dismiss
  glyph as an affordance otherwise, too small a target for the one thing most
  tips ask of the reader: acknowledge it and move on. `TipCardFrame` takes an
  `onActivate` prop for this case; the title-and-body row becomes a
  `role="button"`, keyboard-reachable target that marks the tip read the same
  way the X does. A tip with a live action leaves `onActivate` unset, so its
  one explicit button stays the row's only effect and a click never has to
  pick between running the action and dismissing the card.
- **Motion.** Reveal and exit run 160ms / 180ms ease-out with a 6px rise, and
  a sibling reflows with `layout` when one clears. No scale, no spring.
  Springs stay with shared-layout indicators (see Motion). Reduced motion
  drops the rise.
- **Dismissal is a choice that persists**, including when navigation
  interrupts the exit. See the `TipCard` unmount guard.
- **A live tip announces itself to a screen reader.** Sonner's own toaster
  wraps every ordinary toast in an `aria-live="polite"` region, so a
  confirmation toast is announced the moment it appears. `TipToaster` carries
  the same guarantee for a tip through its own hidden `role="status"` region,
  populated with the tip's title and body once the tip is actually on screen.
  The region itself is always mounted, even with nothing to say, since a live
  region only announces content that changes after it exists in the DOM.

## Recording state machine (pill + composer)

- States: idle | recording | preview. Documented here; no dedicated state module.
- Overlay actions are buttons (keyboard + focus-visible); never mouse-down-only.

## Icons

- lucide (stroke 1.9) is the only icon family. MUI icons only inside sanctioned
  third-party mockups (TutorialForm). Window caption glyphs are the one
  exception: they are SVG paths in `CaptionGlyphs.tsx`, because a caption glyph
  needs a whole-pixel stroke on a 16px grid and an icon component cannot
  guarantee that.
- Third-party provider marks are the exception, and only for identity: each
  provider's own artwork in its published colours, from
  `src/assets/provider-logos/`, via `ProviderLogo`. Never recoloured, never
  treated as a control, never substituted by a lucide glyph — see
  `docs/decisions/provider-logos-are-brand-colour-not-lucide-glyphs.md`.

### Settings rows

- Every row that a page anchors has a leading glyph: `SettingRow` and
  `SettingToggleRow` both take `icon`, and the glyph names the kind of thing
  the row controls (a microphone, a language, a spend ceiling). Rows that
  simply hold a value or a switch follow the same rule, because a section
  where half the rows lead with a mark reads as two half-built lists.
- One size and one stroke, both spread from `settingGlyphProps` in
  `setting-row-chassis.tsx` (22px, stroke 1.9). Never a per-row literal, and
  never a different family: a Material magnifier beside a lucide microphone is
  visible in the same eyeful.
- The family rule covers the whole settings surface, not only the rows: a row
  can lead with a lucide glyph and open a dialog full of Material ones, which is
  one pane to the person who opened it. Every authored glyph under
  `components/settings/` is lucide, dialogs, pickers, hotkey controls and the
  photo well included, and `settings-row-icon-coverage.test.ts` fails on a
  Material import anywhere in that folder. Library chrome that MUI draws for its
  own controls — the `Select` dropdown arrow, for one — is one shape in the
  theme rather than a per-surface choice, so it is not a settings icon and this
  rule does not reach it.
- The magnifier inside the settings search field is the one non-row glyph:
  `settingSearchGlyphProps`, 16px at the same stroke. It is declared beside the
  row props so the two sizes are read together.
- The glyph sits in a lane with a 24px `minWidth` (`leadingGlyphSx`), one
  slot width above the 22px glyph, so every glyph row reserves the same lane
  and the titles share one edge. Every row centres its glyph on its label
  block, described or not: the mark names the row, so it sits on the label's
  axis rather than on the title's first line, and a described row and a
  single-line row put their glyphs on the same axis. A wide control that wraps
  beneath the label stays on its own flex line, so the glyph keeps its place
  beside the text instead of dropping between the two lines. The floor is
  deliberately not a fixed `width`: a
  fixed lane centres the one mark that is wider than it, the identity avatar,
  through both of its neighbours, which left the 48px picture reaching 13px
  into the 16px gutter, 3px of air against its own title and 3px from the card
  edge. Measured on the account page, that read as a crammed row. A wider mark
  gets a lane of its own and both gutters stay at 16px; the trade is that this
  one title starts 26px right of its neighbours, which is the honest
  consequence of a 48px avatar rather than a spacing bug. The mark's
  `flexShrink` is off so it is never squeezed, so do not pad individual titles
  to fake alignment either.
- Glyphs are `aria-hidden` decoration. A row's accessible name is its title,
  its description is the description, and neither ever includes the mark.
- Colour is `text.secondary`, or `text.secondary` lifted to `error.main` on a
  destructive row (`iconTone="danger"`). One glyph colour per scheme; no brand
  hues, no badges, no gradients.
- No tiles. A neutral glyph does not get a filled square behind it, and an
  overdue update does not tint one. Emphasis belongs to the title and to the
  control.
- An action pill spells its verb instead of showing a chevron. Where a glyph
  makes the verb faster to read it takes one at 18px, the size the app's own
  buttons give `startIcon`; verbs that are unambiguous without a mark keep none.
- Icons that carry a key rather than a setting are outside this rule: the
  hotkey chips in the shortcuts card and its dialog summarise keys, not
  settings, so they stay iconless.
- The Overview's model rows name their job, not a provider, and they read one
  record with the AI and models page that owns the same three settings:
  `MODEL_JOB_GLYPHS` in `model-job-glyphs.tsx` holds `AudioLines` for
  transcription, `WandSparkles` for post processing and `MessagesSquare` for
  the assistant. A glyph chosen per surface is how the same job ends up drawn
  two ways on two pages; a provider's own mark still leads a row when one is
  selected, by the identity exception above.
- A group is a card of rows, and its spacing belongs to the page rather than to
  the card. A group's bottom margin does nothing beside another card and adds to
  the row's gap when the row wraps, so the two arrangements disagreed: 32px
  side by side, 64px stacked. The Overview's groups give that margin up
  (`flush` on `SettingGroup`) and the row states the gap once, keeping 32px —
  the rhythm every other settings page uses between its cards — in both.

## Dates

- Display: Intl.DateTimeFormat(undefined, {dateStyle, timeStyle}). No dayjs format strings.

## Radius

- 7 chips and keycaps · 10 tooltips and slider value bubbles · 12 menu papers and
  menu rows · 14 cards/rows/dialogs/inputs (MUI radius 1) · 28 large dialogs ·
  999 pills only. The rungs that are not the shape token live in
  `src/styles/overlay.ts`.

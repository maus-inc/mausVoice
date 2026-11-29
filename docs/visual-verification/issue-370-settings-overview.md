# Settings Overview cards and icon presentation — visual verification

Issue #370 reports the Settings Overview as compressed and visually unbalanced: its
heading does not start where the other pages' headings start, the two cards do not
breathe, their headings and contents do not line up, the Your models marks sit in
heavy rounded tiles, and the AI transcription and Assistant marks say nothing about
the jobs beside them. This report records what the rendered surface showed before
and after the change, measured from the DOM rather than by eye.

## What the code change consists of

Four product changes and one harness fixture, which is the only reason the before
frames show rows at all:

| Change | File |
| --- | --- |
| A group stops carrying spacing when it is one card in a row of cards, so the Overview's 32px gap is stated once and holds when the cards stack as well | `SettingRow.tsx` (`SettingGroup` gains `flush`), `pages/HomeSettingsPage.tsx` |
| The Overview's two cards take their spacing from the row they sit in, instead of that row plus each card's own bottom margin | `pages/HomeSettingsPage.tsx`, `home/QuickShortcutsCard.tsx`, `home/YourModelsCard.tsx` |
| A local model is named without its download size in the row that reports the chosen model | `utils/local-transcription.utils.ts`, `home/YourModelsCard.tsx` |
| The three model jobs read one glyph vocabulary, shared by the card and the page behind it | `model-job-glyphs.tsx`, `home/YourModelsCard.tsx`, `pages/AiModelsSettingsPage.tsx` |
| The harness binds four shortcuts with keyboard event codes, so the Shortcuts card renders rows instead of its loading state and the badges take their modifier glyphs and side labels from the platform | `apps/preview/verify-harness/settings.tsx` |

The heading alignment the issue asks for was already satisfied at this branch's
base — `SettingsContent` no longer takes `my: "auto"`, and every page's `h1` measured
`y = 20` before and after this change at 1280, 1100 and 800. The measurement below
records that rather than claiming a fix.

## What was captured

All captures come from the settings verification harness
(`/verify-harness/settings.html?page=home&theme=<light|dark>`), which mounts the
real `SettingsLayout` and the real pages behind a stand-in for the app shell. The
**before** frame is this branch's base commit `0a97f7e` checked out into its own
worktree and served on a second port; the **after** frame is the working tree. The
hotkey fixture was applied to both, and so was the provider seed described below,
so the only difference between the frames is the product change.

The harness carries one flag the product does not, `?models=glyphs|providers`. It
selects which leading mark the models card draws: `glyphs` (the default) is the
state of a machine with nothing configured, and `providers` seeds a usable key for
each row so the marks can be checked against the provider artwork. Both sets of
captures below come from that one page, differing only in that flag.

| File | Surface |
| --- | --- |
| `docs/assets/settings-overview-370/sheet-light.png` | Two columns, base over branch in each: left at 1280×700 where the cards sit side by side, right at 800×840 where the row wraps and the cards stack. Light. |
| `docs/assets/settings-overview-370/sheet-dark.png` | The same two columns in dark. |
| `docs/assets/settings-overview-370/model-rows.light.png` | The models card's three rows alone at 3× device scale, base over branch, so the marks and the row heights can be compared directly. Light. |
| `docs/assets/settings-overview-370/model-rows.dark.png` | The same rows in dark. |

![Before and after, side by side at 1280 and wrapped at 800](../assets/settings-overview-370/sheet-light.png)

The 1280 column shows the two changes a reader can only see with the cards beside
each other: the models card's first row is one line instead of two, so all three
rows are one height, and the assistant mark is a conversation instead of a robot.
The 800 column shows the one change that only exists when the row wraps: the gap
between the two cards. Both columns are crops of the same region in each build, at
device scale 1, stacked in one image so a reader compares the same pixels. There is
no scaling or retouching between them; the only editing is cropping and the caption
bars.

## Measurements

Taken from the rendered DOM with `getBoundingClientRect` and `getComputedStyle` in
the harness, at the window sizes the app allows (default 1100×700, minimum 800×600).

### Heading and content

| Measure | Before | After |
| --- | --- | --- |
| `h1` top, all eight pages, 1280 / 1100 / 800 | 20 / 20 / 160.6 | unchanged |
| Intro bottom to the first group's heading (1280) | 40px | 40px |
| Overview card top, 1280 | 177.2 | 177.2 |

The heading block is the surface's own and this change does not move it: the issue's
"consistent top alignment" is measured as already true on every page, and the
existing `SettingsLayout.test.tsx` case that pins the heading block's zero margins
still passes.

### Card spacing

| Measure | Before | After |
| --- | --- | --- |
| Gap between the two cards, side by side, 1280 | 32px | 32px |
| Gap between the two cards, stacked, 1100 / 900 / 800 | **64px** | **32px** |
| Gap between groups on any other page, 1100 | 32px | 32px |

The side-by-side gap was already 32px and this change does not alter it: the row's
`gap: 4` is what a person sees there, and `SettingGroup`'s `mb: 4` fell outside the
row exactly as an earlier experiment on this branch predicted. The stacked gap is
where the two rhythms became visible. In that arrangement the same `mb: 4` lands
inside the row and adds to the row's `gap: 4`, so the cards floated 64px apart —
twice the spacing of every other page, on the one page whose two cards are one
subject. The cards now give up the margin (`flush`) and the row states the gap once,
so the space between them is 32px in both arrangements and matches every other
settings page. The 32px that side-by-side already had is therefore preserved, not
created, and the credit for the arrangement belongs to the earlier work.

### Internal padding and title column

| Measure | Before | After |
| --- | --- | --- |
| Card padding | 0 (rows carry it) | 0 (rows carry it) |
| Row padding | `10px 16px` | unchanged |
| Title column inset from the card's inside edge | 17px | 17px |
| Row height, Shortcuts | 59 / 59 / 56 | 59 / 59 / 56 |
| Row height, Your models | 86.4 / 63.2 / 63.2 | **63.2 / 63.2 / 63.2** |
| Your models card height, 1280 | 214.7 | **191.5** |

The two cards already shared one row chassis and one title column: every row on both
cards starts its words 17px inside its card's edge, measured across all six rows.
What did not match was the models card's first row, which stood 23.2px taller than its
neighbours because `Whisper Tiny (77 MB)` wrapped inside a 126px title column. With
the size dropped from the reporting row the three rows are one height, and the card's
two headings and content align to the same column as the card beside it.

### The long-name case

The longest provider name the app ships is `OpenAI Compatible` (17 characters); the
longest local model name without its size is `NVIDIA Parakeet CTC 0.6B` (24). Both
were rendered in the card in the capture browser: each wraps inside its own title
column rather than truncating or pushing the reported location out of the row, and
the row grows to hold the extra lines. The reported value keeps its own ellipsis, so
a long location shortens before the model name does.

### Icon treatment

| Row | Before | After |
| --- | --- | --- |
| AI transcription | `AudioLines` | `AudioLines` |
| AI post processing | `WandSparkles` | `WandSparkles` |
| Assistant mode | `Bot` | **`MessagesSquare`** |

`model-rows.light.png` and `model-rows.dark.png` show the three rows at three times
their size: the first and second marks are unchanged between the builds, and the
third changes from a robot to two overlapping speech bubbles. All three are lucide,
drawn at `settingGlyphProps` (22px, stroke 1.9) in the shared 22px lane, with no
tile, tint or enclosing square — `summaryIconTileSx`, which the issue names, no
longer exists in the tree. `Bot` named a machine for a setting about
how the app talks back; `MessagesSquare` is the conversation, and it stays in the same
family as the dashboard's `MessageSquare` Chats entry while remaining distinct from
it. The three marks are one vocabulary in `model-job-glyphs.tsx`, which the AI and
models page reads too, so the Overview and the page behind it cannot name the same job
two ways.

### Provider marks

`ProviderLogo` still draws each provider's published artwork at the same 22px box
inside the same lane, un-recoloured. Captured from the same settings harness with
`&models=providers`, which seeds a usable key per row so the real `<YourModelsCard />`
resolves to three providers — Groq for transcription, OpenRouter for post processing,
Deepgram for the assistant — on both builds, in both schemes. The seed is the app's
own record shape, and it draws the same marks the preview's `#/provider-marks` fixture
does; the harness is used here so that every capture in this document comes from one
page and one seed.

| File | Surface |
| --- | --- |
| `docs/assets/settings-overview-370/provider-marks.light.png` | The Overview card with three provider marks, base over branch, light |
| `docs/assets/settings-overview-370/provider-marks.dark.png` | The same, dark |

![Provider marks on the Overview card, base over branch](../assets/settings-overview-370/provider-marks.light.png)

Groq's `g`, OpenRouter's ringed `a` and Deepgram's `D` are unchanged between the
two builds in both schemes: same colour, same shape, same 22px box. A provider mark
stands in for the job glyph when a provider is selected, which is why this card shows
three marks and no `AudioLines`, `WandSparkles` or `MessagesSquare` — the glyphs are
what a row falls back to when no provider is configured.

### Stacked arrangement

The row wraps below 1280. At 1100, 900 and 800 the cards stack, each spans the
reading column, both start at the same left edge as the heading, and the gap between
them is 32px — the number the side-by-side case has always shown, now held when the
row wraps. The Shortcuts card measured 176px tall in every arrangement and the
models card 191.5px, so no row wraps differently when the cards stack, and the page
has no horizontal overflow at 800, 900, 1100, 1280 or 1400.

## Gates run

| Gate | Result |
| --- | --- |
| `pnpm --filter desktop check-types` | pass |
| `pnpm --filter desktop lint` (prettier, oxlint, ui-lint) | pass, 0 warnings |
| `pnpm --filter desktop test` | pass, 408 files, 4768 tests |
| `pnpm --filter @maus-inc/preview check-types` | pass |
| `pnpm --filter @maus-inc/preview test` | pass, 26 tests |
| `node scripts/verify/shot-settings.mjs` | exit 0, 24 capture sets, **PROBLEMS: []** |
| `node scripts/verify/click-settings.mjs` (light and dark) | **PASS** in both schemes |

`shot-settings.mjs` was also run against the base build on port 5194 with the same
three viewports, and reports `PROBLEMS: []` there too: the heading alignment the issue
asks for already held at this branch's base, which is why this change does not claim
it as a fix. On the branch build the same run reports `PROBLEMS: []`, and its
`CONSOLE_ERRORS` list is empty in every capture.

## Stageshow gate

Mode: illustrated, because this records captures of the product rather than
composing a figure. Read for this pass: `SKILL.md` (the one idea and the five
failures), `references/verify.md` in full, and the mode split in
`engineering/design-skills.md`.

The You see / You do lines, walked against the frames:

- `fat row` — no. The models rows are one height now instead of one tall row among
  short ones, and the shortcut rows sit at their own even pitch.
- `loose list` — no. The two cards hold three rows each at one pitch, and the cards
  are 32px apart in both arrangements.
- `empty pane` — no. Nothing floats; the cards start under their headings.
- `tight inset` — no. The 16px card inset and the 32px page rhythm are unchanged or
  made consistent, not reduced.
- `cut by the crop` — not in the product. The report's images are crops, and each
  crop's edge falls in the page background, not through a card.
- `mixed icons`, `clipped glyph`, `emoji icon`, `invented mark` — none. One family,
  one size, one stroke, measured above; provider marks are the providers' own.
- `dead space` — no. The models card's excess height, which was 23.2px of wrapped
  model name, is gone.

What the skill's scripted gate cannot judge and was checked by eye instead: optical
centring within the lane, the weight of `MessagesSquare` against `AudioLines` at
22px, and the hover and focus states, which this change does not touch and which the
click harness still walks on every page in both schemes.

## What these captures are not

They are browser-preview captures driven by the harness, not screenshots of a native
Tauri window. GTK, AppKit and Win32 chrome, window controls and native scrollbars are
outside them. Fonts fall back to the system stack where Satoshi is unavailable in the
capture browser, so letterforms differ slightly from a packaged build while the
measured columns, spacing and row heights do not depend on them.

## A gap this change did not close, and why

The Shortcuts card's rows lead with the key itself, in the control column, and have
no leading mark; the models rows lead with one. That is a difference in what the two
cards are about rather than a defect in either, and giving the keystroke rows a glyph
would put an icon beside "Hold to dictate" that only repeats its own verb. The
alternative — reserving an empty lane so the two cards' titles share a column — was
built and measured: it moves every shortcut label 40px right into a gutter with
nothing in it and wraps "Hold to dictate" onto two lines at 1280, so it was rejected.

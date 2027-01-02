/**
 * Generates apps/preview/specs/*.md — one human-editable spec file per
 * registry entry. Re-run with `pnpm --filter @maus-inc/preview gen:specs`
 * after editing THIS script. Direct edits to specs/*.md are preserved
 * unless the generator is re-run (it overwrites).
 *
 * Every value below is copied from the cited source file. Anything not
 * derivable is marked UNKNOWN.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import prettier from "prettier";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "specs");
mkdirSync(root, { recursive: true });

const D = "apps/desktop/src";

const artworkDir = join(
  here,
  "..",
  "..",
  "..",
  "apps",
  "desktop",
  "src",
  "assets",
  "provider-logos",
);

/** Vendored marks, so the artwork and contrast tables cannot go stale. */
const LOGO_FILES = readdirSync(artworkDir)
  .filter((file) => file.endsWith(".svg"))
  .sort((a, b) => a.localeCompare(b));
const readLogo = (file) => readFileSync(join(artworkDir, file), "utf8");
const logoId = (file) => file.replace(/\.svg$/, "");
const logoRootFill = (file) =>
  /<svg[^>]*\sfill="([^"]+)"/.exec(readLogo(file))?.[1] ?? null;
const logoHexFills = (file) =>
  [...readLogo(file).matchAll(/fill="(#[0-9a-fA-F]{6})"/g)].map(
    (match) => match[1],
  );
const isPaired = (file) => /-(?:dark|mono)\.svg$/.test(file);

const LIGHT_SURFACE = "#FFFFFF";
const ONYX_SURFACE = "#161617";

const luminance = (hex) => {
  const channel = (value) => {
    const srgb = value / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const [red, green, blue] = [1, 3, 5].map((at) =>
    Number.parseInt(hex.slice(at, at + 2), 16),
  );
  return (
    0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
  );
};
const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light + 0.05) / (dark + 0.05)).toFixed(2);
};

const pairNames = (file) => logoId(file).replace(/-dark$|-mono$/, "");
const pairedMarks = LOGO_FILES.filter(isPaired);
const pairBaseIds = new Set(pairedMarks.map(pairNames));
const isPairMember = (file) => isPaired(file) || pairBaseIds.has(logoId(file));

const inkMarks = LOGO_FILES.filter(
  (file) => logoRootFill(file) === "currentColor" && !isPairMember(file),
);
const colourMarks = LOGO_FILES.filter(
  (file) => logoRootFill(file) !== "currentColor" && !isPairMember(file),
);
const pairSummary = [...pairBaseIds]
  .sort((a, b) => a.localeCompare(b))
  .map((base) => {
    const sibling = pairedMarks.find((file) => pairNames(file) === base);
    return `\`${base}\` with \`${logoId(sibling)}\``;
  })
  .join(", ");

/** Marks as inline code, the form the artwork list uses. */
const codeList = (files) =>
  files.map((file) => `\`${logoId(file)}\``).join(", ");

const artworkList = [
  `- **Colour marks**: ${codeList(colourMarks)}. Drawn exactly as published, one file for both schemes.`,
  `- **Ink marks**: ${codeList(inkMarks)}. Drawn in \`currentColor\`, so the mark follows the surrounding text ink.`,
  `- **Per-scheme pairs**: ${pairSummary}. The base file on light, the \`-dark\` or \`-mono\` sibling on onyx.`,
].join("\n");

const contrastRows = LOGO_FILES.filter(
  (file) => logoRootFill(file) !== "currentColor",
).map((file) => {
  const fills = logoHexFills(file);
  const surfaces = isPairMember(file)
    ? [isPaired(file) ? ONYX_SURFACE : LIGHT_SURFACE]
    : [LIGHT_SURFACE, ONYX_SURFACE];
  const cells = fills.flatMap((fill) =>
    surfaces.map(
      (surface) => `\`${fill}\` on \`${surface}\` ${contrast(fill, surface)}`,
    ),
  );
  return `| \`${file}\` | ${cells.join("; ")} |`;
});

const contrastTable = [
  "| Mark file | Measured |",
  "| --- | --- |",
  ...contrastRows,
].join("\n");

/** [id, markdown] */
const SPECS = [
  [
    "local-model-catalogue",
    `# Local model catalogue (\`local-model-catalogue\`)

- Status: **recreated**. The real header, row, scale and progress ring driven by fixtures. \`LocalModelManager\` reads the store and the sidecar, so it cannot mount in the preview, and the pieces it composes are the pieces a reviewer needs.
- Source of truth: \`${D}/components/settings/local-models/LocalModelManager.tsx\`, \`ModelCatalogueHeader.tsx\`, \`ModelRow.tsx\`, \`ModelScale.tsx\`, \`ModelProgressRing.tsx\`, \`ModelMarks.tsx\`, \`model-catalogue.ts\`.
- Used in: \`${D}/components/settings/AITranscriptionConfiguration.tsx\` (settings and onboarding), \`${D}/components/onboarding/ChooseTranscriptionForm.tsx\`.

## Purpose
One searchable list of every local transcription model. Each row states what the model is, what it runs on, how it ranks for speed and accuracy, how large it is, and the one action that applies in its current state, so a person picks a model without leaving the dialog.

## Visual tokens
| Element | Value |
| --- | --- |
| Dialog width | 795 px paper with a 40 px content inset and its 1 px border, so the row is the board's 713 |
| Heading | \`h5\` "Models", 600 weight, search field 258 px to its right |
| Device row | \`caption\` facts (RAM, cores, GPU) plus the device chip and the "10 models" count |
| Row radius | \`ROW_RADIUS: 21\`, the board's own curve on its 59 px row; 62 px tall, 1 px border |
| Row gap | 8 px |
| Row padding | 14 px left and 15 px right plus the 1 px border; 8 px vertical |
| Identity mark | 28 px family mark inset 15, 15 px before the name, which starts at 58 |
| Identity | name 18 px 600, purpose line 13 px |
| Comparative columns | 204 px: two 96 px columns 12 px apart, each carrying a 36 px six-step bar of 4.5 x 10 px steps centred under its label. The labels "Speed" and "Accuracy" are drawn once above the list, hidden from assistive technology, because each row already speaks its value with the same word |
| Control column | 169 px minimum: 85 px size slot, 9 px gap, 75 px action slot holding a 75 x 30 pill, the last pill ending 16 px from the row edge. The column grows with a longer state word, up to a 132 px slot, and the name column gives up the difference |
| Pill actions | \`borderRadius: 999\`, 12.5 px 600 label, 30 px tall, filled for the state's one action |

The identity, comparative and control columns keep fixed widths so a size, a bar and a button sit at the same x on every row, and a row with no action yet reserves the pill's 75 px so the columns do not shift while the sidecar reports. The control column is a minimum rather than a maximum: a translated state word longer than the 85 px slot, German's "Wird heruntergeladen..." at 129 px being the longest, widens the column so the pill keeps its 75 px, and the name column gives up that width instead. The labels sit once above the rows rather than in every row, one row gap above the first one, so a longer translation grows a label cell, never a row, and the column is sized to the longest label the shipped locales need. A filtered list with no rows draws no labels, so the empty state never carries a legend for rows that are not there. Below 660 px the row drops the comparison track rather than reserving an empty one, because a reserved track bounded the name at zero and left a narrow row with a mark, a size and an action and no model name. The name wraps to three lines with the badges below it and steps from 18 px to 16 px, so six Whisper sizes and SenseVoice stay whole in a 90 px column, and the count moves to a line of its own under the machine facts.

## Motion
Rows fade their fill on hover through \`cssTransition("background-color")\`, and the selected outline snaps rather than animating. The progress ring draws its arc from \`strokeDasharray\` and never moves: an unreported fraction draws an empty track, and the pill beside it writes the reading.

## States
| State | Identity | Control |
| --- | --- | --- |
| not installed | name, description, acceleration · runtime · languages | size with the download glyph, Download |
| downloading | status "Downloading...", bytes in place of the facts | ring with percent, Pause, Cancel |
| paused | status "Paused" in warning ink, bytes | ring in warning ink, Resume, Cancel |
| verifying | status "Verifying", facts | no control while the check runs |
| ready, selected | check after the name, outline on the row | state "Downloaded" in the size slot, Delete |
| ready, installed | state "Downloaded" in the size slot | Delete |
| unchecked | state "Unchecked" in the size slot | Delete |
| download failed | status "Failed" in error ink, inline Details | size, Retry |
| check failed | fit warning after the name, failure sentence, inline Details | size, Delete, or Download again when the runtime is present |
| empty search | "No models match" with a Clear search action | None |

A row is a button only when the model can become active. Its download, pause, resume, cancel and delete actions are siblings of that button, so using them never selects the model.

## Accessibility
The select control is a native \`button\` labelled "Use {model}". Icon-only marks are \`aria-hidden\`. Each comparative column is \`role="img"\` labelled "{label}: {value} of 6. {description}", and the description says the ranking is not a benchmark. The progress ring is decoration and \`aria-hidden\`. The transfer pill around it is a \`button\` whose accessible name carries the model, the state and the reported percentage, so a screen reader reads the same number the ring draws, and the row's live region announces each change. Every row action carries an accessible name that includes the model. Failure detail opens from a button with \`aria-expanded\` and \`aria-controls\`.

## Live-spec mapping
Row radius is a local constant because it is the board's 21, wider than the shared theme's 14, and the row gap is patch-only because it comes from the list's stack. The dialog width and every column width are local to this surface, so the row lands on the board's own measurements. The six scale steps are patch-only by design: the ranking comes from each model's documented strengths, so the scale is documentation rather than a measurement.
`,
  ],
  [
    "color",
    `# Color · surface ladder & accents (\`color\`)

- Status: **reused** — rendered from \`${D}/styles/palette.ts\` + \`${D}/theme.ts\` colorSchemes.
- Source of truth: \`${D}/styles/palette.ts\`, \`${D}/theme.ts\` (colorSchemes), \`${D}/mui.d.ts\` (level0–3, chrome/chromeHover/chromeActive/onChrome).
- Used in: every themed surface (global).

## Purpose
The 4-tier surface ladder and silver/ink accent. Light uses silver-white surfaces; dark stays neutral onyx. Elevation reads from luminance and hairlines.

## Visual tokens
| Token | Light | Dark |
| --- | --- | --- |
| level0 (canvas) | \`#F3F4F6\` | \`#0C0C0D\` |
| level1 (surface) | \`#FFFFFF\` | \`#161617\` |
| level2 (raised) | \`#E9EBEE\` | \`#1F1F21\` |
| level3 (elevated) | \`#DADDE1\` | \`#2A2A2C\` |
| primary.main (CTA) | \`#1C1D20\` inkSolid.base | \`#FFFFFF\` chalkSolid.base |
| chrome accent | \`#444850\` | \`#C4C0B8\` |
| text primary/secondary/disabled | \`#1C1D20\` / ink(.66) / ink(.36) | \`rgb(242,241,238)\` / onDark(.64) / onDark(.38) |
| divider | ink(.08) | highlight(.08) |
| inkSolid raised/pressed | \`#2A2C30\` / \`#111214\` | Not applicable |
| chalkSolid raised/pressed | Not applicable | \`#F2F0EC\` / \`#FFFFFF\` |

\`surfaceAlpha(hex, α)\` builds translucent chrome from the same hex so faces never drift. \`gold\` is reward-only (inactive); \`red\` destructive-only.

## Motion
Pointer-initiated choices crossfade through the scoped theme transition. Keyboard choices, startup and system changes snap; reduced motion disables the transition.

## States
Light / dark / system (via \`useColorScheme\`, storage key \`mui-mode\`).

## Accessibility
Status vocabulary must be semantic, never color-only (DESIGN.md). Text ramps keep contrast without pure black/white extremes.

## Live-spec mapping
Each ladder/accent field targets the MUI CSS variable (\`--app-palette-*\`) for its scheme. Edits recolor every themed instance site-wide. To persist: edit \`styles/palette.ts\` (ladder/ink/accent) or \`theme.ts\` (chromeHover/chromeActive), affecting every file in the app.
`,
  ],
  [
    "typography",
    `# Typography scale (\`typography\`)

- Status: **reused** — rendered with the real theme variants + \`styles/fonts.css\`.
- Source of truth: \`${D}/theme.ts\` (typography), \`${D}/styles/fonts.css\`, \`${D}/mui.d.ts\` (variant overrides).
- Used in: every text surface (global).

## Purpose
One UI family (Satoshi). Tight Operate scale: display/headline/title/body/label. \`tabular-nums\` global; rail sidebars 224–240px, icons 22px, dense rows 32–36px.

## Visual tokens
| Variant | Size | Line-height | Weight | Spacing |
| --- | --- | --- | --- | --- |
| displayLarge/Medium/Small | 57/45/36 | 1.05/1.08/1.1 | 500 | −.02/−.02/−.015em |
| headlineLarge/Medium/Small | 32/28/24 | 1.15/1.2/1.25 | 600 | — |
| titleLarge/Medium/Small | 22/17/15 | 1.3/1.35/1.35 | 600 | — |
| bodyLarge/Medium/Small | 17/15/13 | 1.5/1.5/1.45 | 400 | — |
| labelLarge/Medium/Small | 15/13/12 | 1.3 | 600 | — |
| h5/body1/body2/button | —/15/13.5/— | —/1.55/1.5/— | 600/400/400/600 | h5 −.02em, button +.01em |

Faces: \`Satoshi\` (Satoshi-Medium.ttf, 100–900) for UI; \`TAN-PARADISO\` (woff2) only for logo wordmark + welcome/name. \`--font-display\` var holds the display face.

## Motion
None (static scale).

## States
All variants render in both schemes; digit stability via tabular-nums.

## Accessibility
Body measure target 65–75ch for prose; dense UI may run narrower. Never use the display face in body/settings.

## Live-spec mapping
Shape radius field is live (derived theme). Family/scale edits are patch-only: edit \`theme.ts\` typography + \`fonts.css\`, affecting all text.
`,
  ],
  [
    "elevation",
    `# Elevation · premiumSurface & hairlines (\`elevation\`)

- Status: **reused** — shadows imported from \`${D}/styles/shadows.ts\`.
- Source of truth: \`${D}/styles/shadows.ts\`, \`${D}/theme.ts\` (\`shadows: Array(25).fill("none")\` + per-component boxShadows).
- Used in: MuiButton (contained/flat), MuiFab, MuiCard, MuiPaper flat, MuiDialog, MuiPopover, MuiTooltip, MuiAccordion, MuiListItemButton selected, TitleBar (titleBarShadow); blue CTA uses accentSurface.

## Purpose
Machined-keycap treatment: 2px inner top emboss + multi-stop soft drop. Borders (1px translucent hairlines) separate faces; shadows only on layered/floating surfaces.

## Visual tokens
- \`premiumSurface.{light,dark}.{rest,hover,active,selected}\` has matching stop structure with mode-tuned geometry and alphas (light neutral ink, dark black). Light rest: inset white .28/.08 + drops ink .06/.06/.035; hover .4/.12 + .08/.09/.06; active inner ink .06 + white .18 + contact; selected .18/.06 + .12/.14. Dark rest: inset white .08/.03 + drops black .35/.35/.28; hover .12/.05 + .4/.42/.35; active inner black .45 + white .04 + contact; selected .14/.05 + .4/.45.
- \`accentSurface\`: same emboss, accent-tinted drop \`rgba(accent, .35)\` 0 6px 16px.
- \`titleBarShadow\`: one inset bottom rim, with no drop (light \`white .5\`; dark \`white .07\`).
- \`hairline\`: \`1px solid ink(α)\` / \`highlight(α)\`, default α .06 (call sites vary by surface and state).

## Motion
State ramps: hover > rest, active collapses to contact-only, selected heaviest. Shadow transitions 200ms easeOut where themed (buttons/cards/paper/fab).

## States
rest / hover / active / selected per scheme; parser-tested (\`shadows.test.ts\` — rgba-only tokens, anything else throws).

## Accessibility
Elevation is never the only signal for selection (selected rows also invert color/weight).

## Live-spec mapping
Hairline alpha is documented patch-only (baked into component borders). To persist shadow tuning: edit \`styles/shadows.ts\`, affecting all listed theme components.
`,
  ],
  [
    "motion",
    `# Motion tokens & transitions (\`motion\`)

- Status: **reused** — values from \`${D}/styles/motion.ts\` + \`theme.ts\` transitions + \`fonts.css\` vars.
- Source of truth: \`${D}/styles/motion.ts\`, \`${D}/theme.ts\` (transitions), \`${D}/styles/fonts.css\` (:root vars).
- Used in: AnimateIn/AnimateSwitch, SegmentedControl, DashboardMenu, DashboardPage, TutorialForm, UnlockedProForm, ElasticSlider, ListTile, AppFab, AppStepper, ThemeModeToggle, HotKey.

## Purpose
Emil Kowalski-grade timing: purposeful cubic-beziers, springs for chrome/shared-layout, tweens for fades/presses. Tool rule: 120–180ms ease-out, no spring-bounce; keyboard-invoked actions never animate; reduced motion honored everywhere.

## Visual tokens
Durations: shortest 100 · shorter 150 · short 180 · standard 220 · complex 280 · enteringScreen 250 · leavingScreen 180 (ms). motion.ts mirrors in seconds: instant .1 · fast .15 · base .2 · enter .25 · exit .18. Easings: easeOut \`cubic-bezier(0.23,1,0.32,1)\` · sharp \`cubic-bezier(0.33,1,0.68,1)\` · easeInOut \`cubic-bezier(0.645,0.045,0.355,1)\`. Springs: snappy \`{420, 32, 0.8}\` · soft \`{280, 28, 0.9}\`. CSS vars: \`--ease-out-quint/cubic/in-out\`, \`--duration-fast/base/enter/exit\`.

## Motion
Springs drive AnimateIn/AnimateSwitch enter-exit, segmented + sidebar shared-layout indicators. Tweens drive press feedback (scale .96–.98, 90–150ms), hovers (150–200ms), dialog/popover enter/exit (250/180ms).

## States
Full motion / reduced motion (springs → opacity fades; ListTile transitions off; bounce dropped; AnimateSwitch renders keyed static).

## Accessibility
\`prefers-reduced-motion\` honored in every animated component; global CSS kill-switch in MuiCssBaseline; keyboard-invoked actions skip animation.

## Live-spec mapping
All duration/easing fields are live (derived theme) — framer-motion springs read from \`motion.ts\` are patch-only (edit constants, rebuild). Persist: \`theme.ts\` transitions + \`motion.ts\`, affecting all listed consumers.
`,
  ],
  [
    "animate",
    `# AnimateIn · AnimateSwitch (\`animate\`)

- Status: **reused** — real components from \`${D}/components/common/AnimateIn.tsx\`.
- Source of truth: \`${D}/components/common/AnimateIn.tsx\`, \`${D}/styles/motion.ts\`.
- Used in: \`${D}/components/settings/AIPostProcessingConfiguration.tsx\`, \`${D}/components/settings/AITranscriptionConfiguration.tsx\`.

## Purpose
Appear/disappear wrapper (AnimateIn) and mutually-exclusive section crossfade (AnimateSwitch, \`mode="wait"\`).

## Visual tokens
No paint of its own; animates opacity/y/scale on a full-width motion.div.

## Motion
AnimateIn: initial \`{opacity 0, y 6, scale .99}\`, exit \`{y −6}\`, \`springSnappy\`; reduced motion → bare opacity fade with \`duration.exit\`. AnimateSwitch: y 8, same spring; reduced motion renders keyed static div (no AnimatePresence).

## States
visible on/off; activeKey swaps; reduced-motion fallbacks.

## Accessibility
Outgoing content wrapped in \`inert\` + \`aria-hidden\` (PresenceGuard) so exiting copies can't be clicked, focused, or read.

## Live-spec mapping
Patch-only (choreography lives in the component). Persist: edit \`AnimateIn.tsx\` / \`motion.ts\`, affecting the two settings configurations.
`,
  ],
  [
    "button",
    `# Button variants

- Status: **reused** — real MUI Button + real theme overrides.
- Source of truth: \`${D}/theme.ts\` (MuiButton).
- Used in: every MUI Button app-wide (dialog actions, forms, onboarding, settings).

## Purpose
Primary actions. contained = main CTA (ink/white); text = quiet; flat = machined surface; chrome = the silver accent CTA.

## Visual tokens
Root: radius 12 · 600 · 15px · padding 8/16 · icons 22px · ripple off · elevation off. contained: ink base/\`#FFFFFF\` text (light), white/\`#0C0C0D\` (dark); flat: level1→2→3; chrome: chrome/chromeHover/chromeActive + onChrome text + accentSurface. Hover: contained/flat lift −1px + hover shadow; text hovers level2, actives level3.

## Motion
Root transition: transform 120ms + bg/color 180ms + shadow 200ms, all easeOut. Press: scale(0.97) root; contained/flat press scale(0.98) + active shadow; chrome presses at scale(0.98) with its accent shadow. No input blocking; hover responds on pointerenter.

## States
default / hover / focus-visible (global 2px brand ring, offset 2) / active / disabled (MUI) / loading (app pattern: disabled + spinner + label swap).

## Accessibility
Real \`<button>\`; disabled state announced; focus-visible ring designed (accent-tinted, 2px, offset 2). Loading keeps the label live text.

## Live-spec mapping
Radius is live (derived theme → every Button). Font/press values patch-only: edit \`theme.ts\` MuiButton, affecting all buttons.
`,
  ],
  [
    "icon-button",
    `# IconButton (\`icon-button\`)

- Status: **reused** — real MUI IconButton + theme overrides.
- Source of truth: \`${D}/theme.ts\` (MuiIconButton).
- Used in: close buttons, trailing actions, AudioPlayerPill, CopyableCommand, ListTile hover buttons.

## Purpose
Compact square-ish action hit area.

## Visual tokens
Radius 12 · text.primary · ripple off · hover level2 fill.

## Motion
transform 120ms + bg 180ms easeOut; press scale(0.96).

## States
default / hover / focus-visible / active / disabled / loading (disabled + spinner pattern).

## Accessibility
Requires \`aria-label\` at every call site (icon-only). 28–48px targets depending on size prop.

## Live-spec mapping
Radius live. Press scale patch-only (\`theme.ts\` MuiIconButton → all icon buttons).
`,
  ],
  [
    "fab",
    `# Fab · AppFab (\`fab\`)

- Status: **reused** — real MuiFab theme + real \`AppFab\`/\`AppFabPosition\`.
- Source of truth: \`${D}/theme.ts\` (MuiFab), \`${D}/components/common/AppFab.tsx\`.
- Used in: no call sites found under components/ for AppFab (likely legacy/reserved — verify before deleting). MuiFab theme is global.

## Purpose
Extended pill CTA + auto-width content-measured AppFab with leading/trailing slots.

## Visual tokens
MuiFab: radius 99 · 18px label · padding 16/24 · icons 26px · rest shadow; info color = level2 fill. AppFab: extended, overflow hidden, label measured by ResizeObserver; contained = primary fill, outline = 1px currentColor on paper; label Stack row spacing 1, px 2, nowrap. Position: absolute bottom/right 32, row gap 2.

## Motion
MuiFab: hover −1px + hover shadow, press scale(0.98); transform 150ms + shadow 200ms easeOut. AppFab width tweens 100ms easeInOut on content change.

## States
default / hover / active / disabled / outline + contained / label-change width tween.

## Accessibility
Real buttons; extended labels are text (announced). Outline variant keeps contrast on paper.

## Live-spec mapping
Fab radius live. Motion patch-only (\`theme.ts\` MuiFab + \`AppFab.tsx\`).
`,
  ],
  [
    "switch",
    `# Switch — square (\`switch\`)

- Status: **reused** — real MUI Switch + theme overrides.
- Source of truth: \`${D}/theme.ts\` (MuiSwitch).
- Used in: every MUI Switch in settings/onboarding (global).

## Purpose
Binary setting toggle with the square shadcn switch-2 look.

## Visual tokens
Thumb radius 3 · track radius 5 · checked thumb+track blue (both switchBase and track rules).

## Motion
MUI default switch tween (theme unmodified).

## States
on / off / disabled on/off / focus-visible (global ring) / hover.

## Accessibility
Native checkbox semantics; keyboard toggling via MUI; label via FormControlLabel or inputProps aria-label at call sites.

## Live-spec mapping
Track + thumb radii live (derived theme → every Switch).
`,
  ],
  [
    "slider",
    `# ElasticSlider (\`slider\`)

- Status: **reused** — real component from \`${D}/components/common/ElasticSlider.tsx\`.
- Source of truth: \`${D}/components/common/ElasticSlider.tsx\`.
- Used in: \`${D}/components/settings/AppKeybindingsDialog.tsx\`, \`${D}/components/settings/AudioDialog.tsx\`.

## Purpose
Accent-filled slider with a blooming thumb and 1:1 drag tracking (local drag value; \`onCommit\` on release/keyboard).

## Visual tokens
Rail/track 4px radius 99 (rail level3, track blue, no border) → 6px on container hover (160ms easeOut). Thumb 16px white circle, 2px blue ring, \`0 1px 3px rgba(0,0,0,.25)\`; hover scale 1.15 + 6px blue 14% halo; drag scale 1.25 + 8px blue 18% halo; focus-visible 3px blue 40% ring. Thumb transforms must re-compose \`translate(-50%,-50%)\` (THUMB_CENTER_TRANSFORM).

## Motion
Thumb transform/shadow 160ms easeOut; container \`whileTap: scale 1.015\` spring {500, 30} — static plain div under reduced motion.

## States
default / hover / drag / keyboard / focus-visible / disabled (MUI) / value-label auto.

## Accessibility
MUI Slider semantics: \`aria-label\` prop, arrow-key support, value text via valueLabelFormat. onCommit (not onChange) persists — screen-reader announcements follow MUI value text.

## Live-spec mapping
Patch-only (sx builder in the component). Persist: edit \`ElasticSlider.tsx\` → the two settings dialogs.
`,
  ],
  [
    "segmented",
    `# SegmentedControl (\`segmented\`)

- Status: **reused** — real component from \`${D}/components/common/SegmentedControl.tsx\`.
- Source of truth: \`${D}/components/common/SegmentedControl.tsx\`, \`${D}/styles/motion.ts\`.
- Used in: AIAgentMode/AIPostProcessing/AITranscription configurations, MoreSettingsDialog, PillPlacementSetting.

## Purpose
Track of mutually exclusive options (Off/API/Local patterns) with a sliding indicator.

## Visual tokens
Track: inline-flex, action.hover fill, radius 2, p 0.5, 1px divider border. Tabs: no indicator; tab radius 1.5, py 1.25 px 2.5, 600, secondary → primary selected; unselected hover primary + white 5% wash. Indicator: absolute inset 0, radius 1.5, paper fill, no shadow.

## Motion
Shared-layout indicator (\`layoutId\` per instance via useId) with \`springSnappy\`; reduced motion renders a static pill. align start/center only changes track self-placement.

## States
selected / unselected / hover / disabled option / keyboard (MUI Tabs arrows) / focus-visible.

## Accessibility
MUI Tabs semantics + \`ariaLabel\` prop; arrow-key navigation; selected tab exposed via aria-selected.

## Live-spec mapping
Patch-only. Persist: edit \`SegmentedControl.tsx\` → the five settings call sites.
`,
  ],
  [
    "text-field",
    `# TextField · Checkbox · Select theme defaults (\`text-field\`)

- Status: **reused** — stock MUI v9 on the real theme (no overrides exist).
- Source of truth: \`${D}/theme.ts\` (absence of overrides is the spec), \`${D}/components/common/Section.tsx\` (checkbox toggle pattern).
- Used in: login/signup, onboarding UserDetailsForm, settings provider fields, dictionary AddTermDialog.

## Purpose
Text entry + selection controls. UNKNOWN: no custom spec — renders MUI defaults in Satoshi on the ladder.

## Visual tokens
MUI v9 outlined defaults; small size typical in settings; error/disabled/focused states stock.

## Motion
MUI defaults (label float, ripple on checkbox/radio).

## States
default / filled / focused / error + helper / disabled / loading (disabled + hint pattern).

## Accessibility
Labels via label/InputLabel; helperText for errors; native input semantics.

## Live-spec mapping
Docs-only. To restyle globally add MuiTextField/MuiCheckbox overrides in \`theme.ts\` → all forms.
`,
  ],
  [
    "hotkey-badge",
    `# HotkeyBadge · DictationInstruction (\`hotkey-badge\`)

- Status: **recreated** — HotkeyBadge imports \`getPrettyKeyName\` from \`utils/keyboard.utils\`, which pulls the zustand store + tauri invoke + platform utils (unsafe in a plain browser). Recreation copies the Box styles verbatim; key labels copy the mapping rules.
- Source of truth: \`${D}/components/common/HotkeyBadge.tsx\`, \`${D}/components/common/DictationInstruction.tsx\`, \`${D}/utils/keyboard.utils.ts:168-200\`.
- Used in: DictationInstruction, FeatureReleaseDialog, KeybindingsForm, TutorialForm, ManualStylingLayout; instruction in HomePage + TutorialForm.

## Purpose
kbd-style badge rendering hotkey chords; instruction row pairs the “Press your hotkey to dictate anywhere” prompt with the badge (opens shortcuts dialog).

## Visual tokens
inline-flex, 1px divider border, radius 0.5 (4px), px 1 py 0.25, weight 600, level1 fill; clickable adds pointer + action.hover. Instruction: row Stack spacing 1, centered; body2 secondary prompt + badge (flexShrink 0). Key rules: KeyX→X, Meta→⌘/⊞, Control→⌃/Ctrl, Shift→⇧/Shift, Alt→⌥/Alt, Function→Fn, arrows→←→↑↓ (platform from navigator in preview; app uses getPlatform()).

## Motion
None (hover fill only on clickable).

## States
default / clickable hover / empty instruction (renders null when no combo).

## Accessibility
Badge is a static label (no role in source); clickable badge is a div with onClick — UNKNOWN whether keyboard activation exists in production (no tabIndex/role in source; flag as a11y gap).

## Live-spec mapping
Badge radius live (recreated). Weight/spacing patch-only: edit \`HotkeyBadge.tsx\` → all listed call sites.
`,
  ],
  [
    "hotkey-recorder",
    `# HotKey recorder field (\`hotkey-recorder\`)

- Status: **recreated** — store-bound (keysHeld, hotkeyStrategy, isRecordingHotkey, setSnackbar). Recreation copies geometry/styles/keyframes verbatim; a local key-capture shim stands in for the store.
- Source of truth: \`${D}/components/common/HotKey.tsx\`.
- Used in: DictationLanguageDialog, HotkeySetting, StyleHotkeysDialog.

## Purpose
Click-to-record hotkey chord field.

## Visual tokens
200×40, centered, radius 1 (8px), pointer; level1 → level2 on focus; 2px transparent border → 2px solid pulsing on focus; hover shows 2px divider border when unfocused and enabled (a disabled recorder draws no hover border); body2 label (secondary when empty: “Recording keys…” / “Set hotkey”; primary when valued).

## Motion
pulseBorder keyframes (blue 50% ↔ blue) 2s ease-in-out infinite while focused. No spring.

## States
empty / valued / recording (focused) / hover / blur-commit; Escape cancels; bridge strategy rejects modifier-only combos with an error snackbar (store path — not simulated).

## Accessibility
Focusable textbox captures shortcuts on focus; each settings recorder has a localized name and describes its current value. Disabled recorders leave the tab order. The pulse indicates focus; native key capture and screen-reader behavior require platform verification.

## Live-spec mapping
Width live (recreated). Pulse + commit logic patch-only: edit \`HotKey.tsx\` → the three settings dialogs.
`,
  ],
  [
    "dialog",
    `# Dialog · DialogTitleWithClose (\`dialog\`)

- Status: **reused** — real MUI Dialog theme + real \`DialogTitleWithClose\`.
- Source of truth: \`${D}/theme.ts\` (MuiDialog, MuiDialogActions), \`${D}/components/common/DialogTitleWithClose.tsx\`.
- Used in: every MUI Dialog; title-with-close in AIAgentModeDialog, AIPostProcessingDialog (+ siblings).

## Purpose
Modal surface with optional close affordance in the title row.

## Visual tokens
Paper: level1, no image, radius 18, hairline, premiumSurface.hover. Actions: padding 24/16/16. TitleWithClose: flex row, gap 1, small IconButton ml auto, aria “Close”, CloseIcon small.

## Motion
MUI dialog enter/exit (theme durations entering 250 / leaving 180).

## States
open / closed / backdrop-click + Esc (MUI) / focus trap / dividers content.

## Accessibility
MUI modal semantics: focus trap, Esc, aria-labelledby via DialogTitle, labelled close button.

## Live-spec mapping
Dialog radius live (MuiDialog paper slot → every dialog).
`,
  ],
  [
    "confirm-dialog",
    `# ConfirmDialog (\`confirm-dialog\`)

- Status: **reused** — real component from \`${D}/components/common/ConfirmDialog.tsx\`.
- Source of truth: \`${D}/components/common/ConfirmDialog.tsx\`.
- Used in: SignInForm, PersonalCredentialsForm, PrivacyDataSettingsPage, UpdateChannelSetting, SystemSettingsPage, ProfileDialog, ManualStylingRow, ToneCreateDiscard, ToneEditConfirmations.

## Purpose
Two-action confirmation (Cancel text + Confirm contained).

## Visual tokens
maxWidth xs fullWidth · DialogContent dividers · actions px 3 pb 2 · labels default “Cancel”/“Confirm” (localized), overridable with button props.

## Motion
MUI dialog enter/exit.

## States
open / closed; custom labels; confirmButtonProps/cancelButtonProps passthrough.

## Accessibility
Inherits dialog semantics; actions are real buttons with localized labels.

## Live-spec mapping
Patch-only. Persist: edit \`ConfirmDialog.tsx\` → all direct call sites. Radii follow the dialog + button specs (live).
`,
  ],
  [
    "popover-menu",
    `# MenuPopover · MenuPopoverBuilder (\`popover-menu\`)

- Status: **reused** — real components from \`${D}/components/common/MenuPopover.tsx\` + MuiPopover theme.
- Source of truth: \`${D}/theme.ts\` (MuiPopover), \`${D}/components/common/MenuPopover.tsx\`.
- Used in: ConversationListItem, ContextMenu, Header, AppStylingRow, ManualAddStyle, ManualStylingRow, TranscriptionToneMenu.

## Purpose
Anchor menu of ListTile rows + dividers + hover submenus + generic builders.

## Visual tokens
Popover paper uses the shared chrome-menu radius, hairline, rest shadow and background; it scrolls vertically when needed. The default anchor is bottom-center → top-center, and mousedown stops propagation. A submenu anchors to the right of its parent and uses the same paper styling.
## Motion
MUI popover enter/exit; submenu opens on mouseenter, closes on mouseleave (hide-timer ref present).

## States
open / closed / submenu open / item activation (closes via injected close).

## Accessibility
Action rows expose the menuitem role on the focusable control itself; checked style rows expose menuitemcheckbox and their current state. A separate edit action is a sibling, not a nested control. Actions that open a dialog can wait for the menu's exit and trigger-focus restoration before opening it; New style and Edit style use this handoff. Opening focuses the first action. Up/Down wrap between actions; Home/End move to the ends, Enter/Space activate, Tab closes, and Escape restores the trigger through MUI Popover. A keyboard-opened submenu focuses its first action; ArrowLeft closes it. After keyboard navigation, a stationary pointer does not add a second hover highlight; moving the pointer restores hover feedback. Generic builder content retains its own semantics. Native screen-reader behavior has not been verified.
## Live-spec mapping
Popover radius live. Item/menu logic patch-only → seven call sites.
`,
  ],
  [
    "context-menu",
    `# ContextMenu · useContextMenu (\`context-menu\`)

- Status: **reused** — real component/hook/provider from \`${D}/components/common/\`.
- Source of truth: \`ContextMenu.tsx\` (provider), \`ContextMenuSurface.tsx\` (surface), \`useContextMenu.tsx\` (hook), and \`context-menu.constants.ts\`.
- Used in: ChatMessageBubble, ConversationListItem, Root (provider), ManualStylingRow, TranscriptRow.

## Purpose
Right-click menus with viewport clamping, clipboard menu on editables (provider), focus restoration.

## Visual tokens
Constants in \`context-menu.constants.ts\` (MENU_OFFSET, PADDING, MENU_MIN_WIDTH, MENU_MAX_HEIGHT, ITEM_HEIGHT). The surface is capped to the viewport and positioned using its measured dimensions. Items: label + optional icon + accelerator; danger = error.main; disabled dimmed. Portal to body at zIndex 1400.
## Motion
Instant open at cursor + offset; no enter animation in source. Closes on click-away, external scroll, blur, Esc.

## States
default / empty list (falls through to native menu) / danger / disabled / divider / autoFocus.

## Accessibility
Menu auto-focuses without scrolling the page; arrows/Enter navigate (actionable indices skip dividers); Esc captured + focus restored only when the dismissal keeps focus in-page (click-away/scroll do NOT steal focus back); outgoing focus target prefers the right-clicked element. Keyboard navigation reveals the active item within a scrolling menu and suppresses a stale hover highlight until the pointer moves. Scroll dismissal starts after the opening frame, so a previously queued scroll does not close the menu as it opens.
## Live-spec mapping
Patch-only (constants + handlers in source). Changes apply to all call sites.
`,
  ],
  [
    "tooltip",
    `# Tooltip · Conditional · ToolParams · Bouncy (\`tooltip\`)

- Status: **reused** — real theme + real components.
- Source of truth: \`${D}/theme.ts\` (MuiTooltip), \`ConditionalTooltip.tsx\`, \`ToolParamsTooltip.tsx\`, \`onboarding/BouncyTooltip.tsx\`.
- Used in: global (MuiTooltip); ToolParams in ToolPermissionPrompt; Conditional in SettingSummaryRow; Bouncy in TutorialForm.

## Purpose
Hover hints; conditional passthrough; JSON param inspector; onboarding attention bubble.

## Visual tokens
Themed tooltip: 13px/550, radius 10, padding 8/12, premiumSurface.rest. ToolParams: InfoOutlined 16 secondary, cursor help, arrow top, pre-wrapped JSON (reason key stripped), renders null when empty. Bouncy: absolute bottom strip, 8px arrow, primary.main fill + contrast text, px2 py1, radius 8, drop-shadow(0 4px 8px rgba(0,0,0,.2)).

## Motion
MUI tooltip fades. Bouncy: bounce 1s ease-in-out infinite + fadeIn 0.2s ease-out both (bounce dropped under reduced motion); exit fadeOutDown 0.2s forwards; pointer-events only while visible.

## States
hover / placement variants / conditional on-off / empty params null / bouncy show-hide-delay-align.

## Accessibility
MUI tooltips expose via aria on focus/hover. Bouncy is presentational (no role in source).

## Live-spec mapping
Tooltip radius live. Bouncy choreography patch-only → TutorialForm.
`,
  ],
  [
    "snackbar",
    `# Snackbar emitter with Sonner (\`snackbar\`)

- Status: **recreated**. \`SnackbarEmitter\` routes store events through Sonner. \`SonnerToaster\` supplies the shared position and styling.
- Source of truth: \`${D}/components/root/SnackbarEmitter.tsx\`, \`${D}/components/root/snackbar-emit.ts\`, \`${D}/components/root/SonnerToaster.tsx\`, \`${D}/actions/app.actions.ts\`, \`${D}/utils/app.utils.ts\`.
- The emitter handles every \`showSnackbar\` and \`showErrorSnackbar\` call site; direct Sonner calls share the root toaster.

## Purpose

Bottom-right transient app messages (info/success/error).

## Visual tokens

A neutral level1 card with a hairline, premium hover shadow, and theme radius. A status icon and tone-on-tone close button keep status clear. All toast types share one surface at the bottom-right.

## Motion

The toaster fallback duration is 4000ms. \`showSnackbar\` sends 5000ms by default, or 10000ms for messages over 100 characters. The close button is enabled.

## States

Info, success, or error, then dismissed. The emitter sends each new snackbar counter once.

## Accessibility

The close button is enabled. The app emitter does not move focus; Sonner owns toast announcement semantics.

## Live-spec mapping

The preview recreation mirrors production. Persist: edit \`${D}/components/root/SonnerToaster.tsx\` for shared position and styling; edit \`${D}/components/root/SnackbarEmitter.tsx\` / \`${D}/components/root/snackbar-emit.ts\` and \`${D}/actions/app.actions.ts\` / \`${D}/utils/app.utils.ts\` for message behavior.`,
  ],
  [
    "feedback",
    `# Progress · loading · empty states (\`feedback\`)

- Status: **reused** — real \`AppCircularProgress\`, \`CenterLoading\`, \`CenterMessage\`.
- Source of truth: \`${D}/components/common/AppCircularProgress.tsx\`, \`CenterLoading.tsx\`, \`CenterMessage.tsx\`.
- Used in: no call sites found under components/ for any of the three — reserved primitives (verify before deleting).

## Purpose
Determinate/indeterminate progress; full-area loading; titled empty states with optional action.

## Visual tokens
AppCircularProgress: size/value passthrough, determinate iff value set. CenterLoading: full-height centered stack, spacing 2, pb 8. CenterMessage: flex-1 minHeight 100% centered, px 2 py 8, Container xs, stack spacing 2.

## Motion
MUI spinner animation; no custom motion.

## States
indeterminate / determinate value / loading / title-only / title+subtitle+action.

## Accessibility
Empty states are text + real action buttons. UNKNOWN: no role=status/busy wiring in source (verify).

## Live-spec mapping
Patch-only (layout in components). No known call sites.
`,
  ],
  [
    "card-paper",
    `# Card · Paper (\`card-paper\`)

- Status: **reused** — real MUI theme (MuiCard/MuiPaper).
- Source of truth: \`${D}/theme.ts\` (MuiCard, MuiPaper).
- Used in: cards, panels, table containers, wizard surfaces (global).

## Purpose
Clickable/raised card vs flat/outlined panels.

## Visual tokens
Card: level1, radius 16, hairline .05, premiumSurface.rest; default variant flat + elevation 0. Paper: default flat + elevation 0; outlined = level1 + hairline .08; flat = level1 + rest shadow + hairline .04.

## Motion
transform 180ms + shadow 200ms easeOut. Card hover: translateY(−1px) + hover shadow. Paper flat has the transition but no hover rule.

## States
default / hover (card) / outlined / flat / disabled n/a.

## Accessibility
Cards are divs; interactive cards must add role/tabindex at call sites (verify per site).

## Live-spec mapping
Card radius live. Hover/ ramp patch-only (\`theme.ts\` MuiCard/MuiPaper → global).
`,
  ],
  [
    "list-tile",
    `# ListTile (\`list-tile\`)

- Status: **reused** — real component + MuiListItemButton/MuiListItemText theme.
- Source of truth: \`${D}/theme.ts\` (MuiListItemButton, MuiListItemText), \`${D}/components/common/ListTile.tsx\`, \`OverflowTypography.tsx\`.
- Used in: MenuPopover, DashboardMenu, UpdateListTile, AppStylingRow, ManualStylingRow.

## Purpose
Universal row: leading/trailing with hover swap, title/subtitle, selected state, href/cmd-click, motion indicator slot.

## Visual tokens
Button: radius 14, mb 4, minHeight 44, py 10; hover ink/highlight .04; selected light = ink fill + level1 text (primary 650) + secondary highlight .72 + selected shadow; dark = level2 + selected shadow. Primary text 550/.9375rem/−.01em. HoverButton swaps idle→icon-button (my −1, mx −1.5) on row hover; clicks stop propagation. On clickable rows the trailing slot sits outside the row button — no nested controls; plain clicks there still reach the row action.

## Motion
bg 100ms (shortest) + transform 90ms var(--ease-out-cubic); active scale(0.975) — explicitly no will-change (tested jank-free on Apple Silicon/Intel/Win11/Linux iGPU). Reduced motion: transition none, no press scale.

## States
default / hover (swap) / selected / disabled / href (+cmd-click new tab) / leading/trailing actions / indicator slot.

## Accessibility
Rows with an onClick handler or href use ListItemButton (button semantics, keyboard activation, focus-visible ring); action menus can put menuitem or menuitemcheckbox semantics on that focusable control. Presentation-only rows use a static container so nested switches do not activate a row press transform. Disabled static rows are inert. OverflowTypography provides tooltips for truncated titles.

## Live-spec mapping
Row radius live. Press/swap choreography patch-only: \`ListTile.tsx\` + \`theme.ts\` → six call sites.
`,
  ],
  [
    "table",
    `# AppTable (\`table\`)

- Status: **reused** — real component from \`${D}/components/common/AppTable.tsx\`.
- Source of truth: \`${D}/components/common/AppTable.tsx\`.
- Used in: no call sites found under components/ — reserved primitive (verify before deleting).

## Purpose
Virtualized sortable table (react-virtuoso) in Paper.

## Visual tokens
Div-based MUI table, separate borders, fixed layout; weight/fixed column widths; head cells level1, pointer + TableSortLabel when sortable.

## Motion
None (instant sort).

## States
unsorted / asc / desc / empty / footer / custom row component.

## Accessibility
Headers are clickable cells with sort labels; UNKNOWN: aria-sort wiring (MUI TableSortLabel handles direction; verify table roles in div mode).

## Live-spec mapping
Patch-only. No known call sites.
`,
  ],
  [
    "accordion",
    `# Accordion (\`accordion\`)

- Status: **reused** — real MUI theme (MuiAccordion*).
- Source of truth: \`${D}/theme.ts\` (MuiAccordion, Summary, Details).
- Used in: settings groups, diagnostics (any MUI Accordion).

## Purpose
Collapsible content groups.

## Visual tokens
level1, radius = shape 14, premiumSurface.rest, no :before divider, expanded margin auto. Summary 15/600 primary; details 14 secondary.

## Motion
MUI collapse tween.

## States
expanded / collapsed / disabled.

## Accessibility
MUI accordion semantics (button + region, aria-expanded).

## Live-spec mapping
Radius follows the global Shape field (live). Summary/details type patch-only.
`,
  ],
  [
    "stepper",
    `# AppStepper (\`stepper\`)

- Status: **reused** — real component from \`${D}/components/common/AppStepper.tsx\`.
- Source of truth: \`${D}/components/common/AppStepper.tsx\`.
- Used in: no call sites found under components/ — reserved primitive (verify before deleting).

## Purpose
Vertical wizard stepper with active pill.

## Visual tokens
Active StepLabel: radius 64 pill, primary.main, px 1.5 py 0.5, label 18/600 contrast, icon 22 contrast scale 1.1; base label 16, icons 20; completed show Check; non-clickable opacity .5.

## Motion
bg/padding/font-size/color/transform 180ms short; clickable hover scale 1.05 + pointer.

## States
pending / active / completed / clickable / locked (readyIndex) / disabled opacity.

## Accessibility
Clickable steps are onClick labels — UNKNOWN: no button role/tabindex in source (flag as a11y gap).

## Live-spec mapping
Patch-only. No known call sites.
`,
  ],
  [
    "typography-helpers",
    `# Overflow · Edit · WithMore · CopyableCommand (\`typography-helpers\`)

- Status: **reused** — real components.
- Source of truth: \`OverflowTypography.tsx\`, \`EditTypography.tsx\`, \`TypographyWithMore.tsx\`, \`CopyableCommand.tsx\`.
- Used in: ChatMessageBubble + ListTile (Overflow); TranscriptRow (WithMore); EditTypography + CopyableCommand have no call sites found (reserved).

## Purpose
Ellipsis-with-conditional-tooltip; click-to-edit text/number; clamped prose with More/Less; copyable code block.

## Visual tokens
CopyableCommand: row stack spacing 1, centered, p 1.5, radius 8, action.hover fill; code monospace .8rem break-all lh 1.5; icon 16 (check success.main after copy). WithMore: -webkit-box clamp, localized More/Less button.

## Motion
CopyableCommand icon swap 0.2s ease (transform+opacity); copied check reverts after 2000ms.

## States
fits/overflows · display/edit/commit/cancel/invalid · clamped/expanded · copied/idle.

## Accessibility
EditTypography commits on Enter, cancels on Esc (verify labels at call sites); copy button is a real IconButton (add aria-label at call site — verify).

## Live-spec mapping
Patch-only per component → listed call sites.
`,
  ],
  [
    "waveform",
    `# AudioWaveform (\`waveform\`)

- Status: **reused** — real component from \`${D}/components/common/AudioWaveform.tsx\`.
- Source of truth: \`${D}/components/common/AudioWaveform.tsx\`.
- Used in: MicrophoneTester, MicCheckForm. The native pill ports this physics (rust_macos_pill constants “ported from AudioWaveform.tsx”).

## Purpose
Live SVG level waves for mic input.

## Visual tokens
120×36 default (props), stroke 1.6, 3 waves (freq .8/1.0/1.25, mult 1.6/1.35/1.05, offsets 0/.85/1.7, opacity 1/.78/.56), ≥72 segments, round joins.

## Motion
rAF loop: smoothing 0.18 toward target, decay 0.985/frame, phase step 0.11 + gain 0.32×level, amplitude clamp .03–1.3, processing base level 0.16.

## States
active/live · idle · processing shimmer · custom stroke/size/baseline.

## Accessibility
Presentational canvas (verify aria-hidden at call sites).

## Live-spec mapping
Patch-only (physics in component). Persist → mic tester + mic check form. Pill must be re-ported by hand if physics changes.
`,
  ],
  [
    "logo",
    `# Logo · LogoWithText (\`logo\`)

- Status: **reused** — real components + real PNG assets.
- Source of truth: \`${D}/components/common/Logo.tsx\`, \`LogoWithText.tsx\`, \`${D}/assets/app-logo-*.png\`.
- Used in: TitleBar, login/welcome surfaces.

## Purpose
Product mark + wordmark lockup.

## Visual tokens
PNG mark at 32/64/192; wordmark in TAN-PARADISO (display face sanctioned here).

## Motion
None.

## States
mark / lockup / compact spacing (\`compact\`) / ellipsis truncation / wordmark hidden (\`hideWordmark\`).

## Accessibility
Decorative adjacent to text (verify alt/aria-hidden at call sites).

## Live-spec mapping
Patch-only (assets + lockup component).
`,
  ],
  [
    "provider-logo",
    `# ProviderLogo · third-party marks (\`provider-logo\`)

- Status: **reused** — the real component and the real vendored artwork.
- Source of truth: \`${D}/components/common/provider-logos/ProviderLogo.tsx\`, \`ProviderLogos.tsx\` (generated), \`${D}/assets/provider-logos/\` (artwork + a provenance README).
- Used in: \`ApiKeyList.tsx\` (provider menu, edit caption, key card), \`home/YourModelsCard.tsx\`, \`pages/AiModelsSettingsPage.tsx\`, \`PersonalApiKeyDialog.tsx\`.

## Purpose
Say *which* provider a setting or a key belongs to, using the provider's own mark.
The mark never replaces the provider's name, and it never encodes whether the
provider is local or remote — that is a security claim and it lives in prose.

## Artwork
Vendored SVG in \`apps/desktop/src/assets/provider-logos/\`, generated into
\`ProviderLogos.tsx\` by \`pnpm --filter desktop run gen:provider-logos\`. Never
hot-linked: the Tauri CSP allows \`img-src 'self' asset: data: blob:\` only, and a
remote fetch would tell a third party that settings were opened.

Three kinds of mark, one rule each. The list below is read from the vendored
files when this spec is generated, so it cannot drift from the artwork:

${artworkList}

A mark is never recoloured, tinted with the app palette, put on a coloured chip,
outlined, rotated or stretched. A provider with no verifiable published mark
renders nothing, and the name beside it carries the identity; the asset README
records which providers those are and why.

## Contrast
Colour marks clear the 3:1 floor for a non-text graphic on the surface they are
drawn on, measured by \`ProviderLogo.test.tsx\`. Ratios below are computed from
the same fills at generation time; a paired file is measured only on the surface
its sibling does not cover, because that is the surface it is used on.

${contrastTable}

## Sizes
12px (default) and 13px (crisp preset and automatic optical step for wide or
fine-stroke marks: OpenRouter, DeepSeek, Azure, OpenAI, Cerebras) as a
bottom-right corner overlay on the \`Your models\` overview card over 24px or
26px stock job glyphs via a transparent radial CSS mask cutout, 14px in a key
card caption, 16px in the provider menu and disclosure sentence, 20px in
\`PersonalApiKeyDialog\`, and 22px leading a settings row. House rule
(\`.agents/skills/brand/references/logo-usage-rules.md\`): 24px minimum for a mark
standing alone, so a mark is never the only thing labelling a control at these
sizes — the name is always beside it (including on degraded \`Re-enter key\` and
\`Needs attention\` rows).

## Accessibility
\`aria-hidden\` wherever the provider's name is already rendered. \`\`role="img"\`\` plus
\`\`aria-label\`\` only where the mark is the sole identifier. The box is a
non-interactive \`\`span\`\`; a mark is never a button.

## Live-spec mapping
Size is patch-only: the value lives at each call site, not in the theme.
`,
  ],
  [
    "dashboard-menu",
    `# DashboardMenu sidebar rail (\`dashboard-menu\`)

- Status: **recreated shell** — the real menu reads the store (assistant-mode flag, update availability) + app router. Recreation copies rail wash/geometry/indicator verbatim and renders REAL ListTile + MorphNavIcon rows.
- Source of truth: \`${D}/components/dashboard/DashboardMenu.tsx\`, \`UpdateListTile.tsx\`.
- Used in: DashboardPage, AppSideEffects.

## Purpose
Left rail navigation with a gliding active indicator.

## Visual tokens
Rail: radius 16, margin 0.35rem, hairline .05, 180deg wash (light level1 .7→level0 .35; dark level2 .55→level0 .2). List px 1.5 pb 2 pt 0.5; rows mb 0.5; selected ListItemButton forced transparent (indicator paints the fill). Indicator: absolute inset 0, radius 14, ink fill light / level2 dark, selected shadow.

## Motion
Shared-layout indicator (\`layoutId="sidebar-active"\`) with \`springSnappy\`; static box under reduced motion. Row press from ListTile.

## States
per-route selected / settings pinned bottom / update tile conditional / hover / reduced motion.

## Accessibility
Rows are ListTile buttons; indicator is pointer-events none (decorative).

## Live-spec mapping
Indicator radius live (recreated). Rail wash patch-only: edit \`DashboardMenu.tsx\` → DashboardPage.
`,
  ],
  [
    "morph-icon",
    `# MorphNavIcon (\`morph-icon\`)

- Status: **reused** — real component from \`${D}/components/common/MorphNavIcon.tsx\`.
- Source of truth: \`${D}/components/common/MorphNavIcon.tsx\`.
- Used in: DashboardMenu, TitleBar.

## Purpose
State-swapping glyphs that morph instead of cutting.

## Visual tokens
inline-flex box size×size, svg block; MorphIcon size 22, currentColor, strokeWidth 1.85, spring “snappy”.

## Motion
morphicons snappy spring between icon nodes (e.g. Square↔Copy for maximize/restore).

## States
per-icon nodes / sizes / colors.

## Accessibility
Decorative inside labelled buttons (verify aria at call sites).

## Live-spec mapping
Patch-only → DashboardMenu + TitleBar.
`,
  ],
  [
    "layout",
    `# PageLayout · SplitLayout · Section · SettingSection · FadingScrollArea · CollapsingHeaderPage · ScrollListPage (\`layout\`)

- Status: **reused** — all real components.
- Source of truth: \`PageLayout.tsx\`, \`SplitLayout.tsx\`, \`Section.tsx\`, \`SettingSection.tsx\`, \`FadingScrollArea.tsx\`, \`CollapsingHeaderPage.tsx\` (+ \`collapsingHeader.ts\`), \`ScrollListPage.tsx\`.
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
`,
  ],
  [
    "settings-row",
    `# SettingRow · SettingToggleRow · SettingGroup (\`settings-row\`)

- Status: **reused** — rendered from \`${D}/components/settings/SettingRow.tsx\` over \`setting-row-chassis.tsx\`.
- Source of truth: \`${D}/components/settings/SettingRow.tsx\`, \`${D}/components/settings/setting-row-chassis.tsx\`.
- Used in: every page under \`${D}/components/settings/pages/\`, and the overview cards via \`SettingSummaryRow.tsx\`.

## Purpose
One row chassis for a whole settings surface. A card mixes four shapes: a row that opens a dialog, a row that holds a control, a row that reports a value, and a switch row. They read as one list only because all four lead with a mark in the same lane and put their controls in the same right-hand column.

## Visual tokens
Row: min-height 56, px 2, py 1.25, gap 2, radius 1 (14) on the group card, hairline dividers between rows, level1 face. Label block: glyph lane then text column, gap 2. Glyph lane: \`settingGlyphProps\` = size 22, strokeWidth 1.9; lane min-width/height 22, flexShrink 0, children flexShrink 0 so the 48px avatar takes a lane of its own rather than being centred through its neighbours; colour \`text.secondary\`, or \`error.main\` under \`iconTone="danger"\`. Provider marks use the same 22px box via \`ProviderLogo\`; the identity row leads with the avatar instead. No tiles, no tinted squares.

## Motion
Static rows do not animate. Interactive rows: background-color 150ms ease on hover, 2px primary outline at offset −2 on focus-visible, disabled rows at 0.5 opacity with \`not-allowed\`. Switch rows carry no press scale.

## States
static / interactive (hover, focus-visible, active, disabled) / switch on-off / value / action pill (primary, error) / danger group / wide control wrapping below the label block on narrow cards / long title wrapping beside the glyph.

## Accessibility
A row is a \`<button>\` only when it acts. Switch rows are a \`<label>\` around the input, named by \`aria-labelledby\` on the title and described by \`aria-describedby\` on the description. The glyph is \`aria-hidden\` in every shape, so the leading icon is never part of the name.

## Live-spec mapping
Patch-only: the glyph size, the lane and the danger tint are constants in \`setting-row-chassis.tsx\`. Persist there, and every settings page follows.
`,
  ],
  [
    "local-style",
    `# LocalStyleProfilesSettings (\`local-style\`)

- Status: **reused**: the demo renders the real \`LocalStyleProfilesSettings\` from \`${D}/components/settings/LocalStyleProfilesSettings.tsx\`.
- Source of truth: \`${D}/components/settings/LocalStyleProfilesSettings.tsx\` over the shared \`SettingRow\` / \`SettingCard\` chassis.
- Used in: \`${D}/components/settings/AIPostProcessingConfiguration.tsx\`, the Local panel of the AI post-processing dialog.

## Purpose
The on-device style editor. It tunes one style at a time, a built-in style or a custom local profile, and previews the result so a setting's effect is visible without leaving the dialog. A wide container pins the preview beside the controls. A narrow container stacks it below them, and the post-processing dialog holds the panel at that narrow measure in every mode. Everything it edits runs locally: no provider, no network call.

## Visual tokens
Wrapper: \`container-type: inline-size\` with \`container-name: local-style-panel\`. Grid: one column at \`gap: 3\` (24px); at \`@container local-style-panel (min-width: 820px)\` the tracks become \`minmax(0, 1fr) 300px\`. The preview sits in column 2, row 1 and scrolls with the page; the controls lead in the DOM, so the stacked layout reads and tabs through the knobs before the result. Cards are \`SettingGroup surface="flat"\` on the dialog paper face, radius 14 from the shared card, hairlines between rows. Tabs: \`labelMedium\`, \`min-height: 0\`, \`py: 1\`, \`px: 0\`, \`mr: 3\`, 2px \`text.primary\` indicator, selected label \`text.primary\` and the rest \`text.secondary\`. The override marker is a 5px dot 6px clear of the tab label. Preview result: a removed token is \`text.secondary\` with a line-through, an added token is \`text.primary\` with a 1px underline, and the count sits in \`labelSmall\`.

## Motion
\`AnimateSwitch\` swaps the API, Local and Off panels. The preview column does not animate. Rows keep the shared hover and focus transitions.

## States
Built-in style / custom profile (name, base style, delete) / overrides present (Reset to defaults, per-section marker, Reset section) / profile limit reached (New profile disabled, explained in text) / delete confirmation. Preview: English only, blank sample, cleanup that keeps the original text, unchanged, capitals and sentence marks only, a sample too long to diff, and an edited sample with Restore sample.

## Accessibility
Tabs carry \`id\`, \`aria-controls\` and \`aria-labelledby\` to their panels, and an unselected panel is \`hidden\`. Switches are named by the row title through \`aria-labelledby\` and described through \`aria-describedby\`. The override dot is \`aria-hidden\` and paired with a visually hidden "customized" label inside the tab. The change count is a polite \`role="status"\`. Focus is visible on every control: 2px outline at offset 2 on buttons and switches, a 2px border swap on the outlined selects and fields.

## Live-spec mapping
Patch-only: the container query and the 300px preview track are constants in \`LocalStyleProfilesSettings.tsx\`. The rows, selects and switches follow the shared chassis, so a change there moves this panel too.
`,
  ],
  [
    "titlebar",
    `# TitleBar · ThemeModeToggle · WindowResizeHandles (\`titlebar\`)

- Status: **reused** — real components; Tauri calls gated by \`isTauriRuntime()\` so controls safely no-op in a plain browser.
- Source of truth: \`root/TitleBar.tsx\`, \`ThemeModeToggle.tsx\`, \`WindowResizeHandles.tsx\`, \`utils/env.utils.ts\`, \`src-tauri/capabilities/default.json\`.
- Used in: PageLayout (→ AppWrapper).

## Purpose
Frameless custom chrome: drag region + theme toggle + logo + window controls; invisible resize grips (decorations:false removes the OS border).

## Visual tokens
Bar 40px (DESIGN.md says ~46 — code is 40), level1 @ .88/.92 + blur(18px) saturate(1.2) + titleBarShadow, bottom hairline .06/.05, zIndex 20. Controls 16px glyphs in 28px buttons; theme toggle 28×28 radius 12 secondary, menu items 16px icons + check. Drag region full-bleed + double-click toggles maximize. Dragging it restores a maximized window under the pointer before the move starts.

## Motion
Toggle transitions 150ms easeOut (bg/color/transform). Choosing Light, Dark or System with a pointer crossfades the scheme over 150ms easeInOut. Where the View Transition API runs (macOS and Windows) the whole root snapshot crossfades, including shadows and canvas, and the first pointer movement or press during it ends it early so the page takes input. On Linux only palette paint (surfaces, borders, text) crossfades, and canvas content repaints when it redraws. Keyboard choices, system changes and reduced motion snap. Maximize glyph morphs Square↔Copy via MorphNavIcon; no bounce.

## States
light/dark/system · roomy (>627px, including 800px minWidth) / compact controls (≤627px, wordmark kept) / ellipsis truncation / wordmark hidden (≤261–267px) · maximized/unmaximized icon · hover/press on controls · drag/double-click (Tauri only) · resize grips (Tauri only).

## Accessibility
Controls are IconButtons with localized labels (verify aria-labels in source); theme menu is a real MUI Menu with checks.

## Live-spec mapping
Docs-only (chrome geometry + Tauri wiring). Persist: edit \`TitleBar.tsx\` (+ capabilities JSON for new window commands) → PageLayout. NOTE: every window command must be listed in \`src-tauri/capabilities/default.json\` or controls fail silently.
`,
  ],
  [
    "native-pill",
    `# Native overlay pill — dictation (\`native-pill\`)

- Status: **recreated** — painted by a separate native process (rust_macos_pill, Cairo) outside the webview; direct reuse impossible. Canvas recreation from exact constants.
- Source of truth: \`packages/rust_macos_pill/src/constants.rs\`, \`draw.rs\`, \`state.rs\`, \`gfx.rs\`, \`packages/rust_pill_shared/src/lib.rs\`, \`${D}/components/root/OverlaySyncSideEffects.ts\` (payload).
- Used in: native overlay window. Phases idle/recording/loading/paused; sizes dictation/assistant_compact/expanded/typing. Placement configured by PillPlacementSetting.

## Purpose
Always-on-top state surface: movement/size conveys state, not choreography.

## Visual tokens
Window 200×86 · pill area 48 · min 48×6 → expanded 120×32 · radius = min(w,h)/2 capped 16 (true capsule; cap scales with drag inflate) · bg black lerp(.6→.92, expand_t) · border white .3 inset .5px 1px. Waveform: 3 white waves (freq .8/1/1.25, mult 1.6/1.35/1.05, offsets 0/.85/1.7, opacity 1/.78/.56), stroke 1.6 round, amplitude pill_h×.75×clamp(level×mult,.03,1.3), pad pill_h×.1, alpha ×expand_t. Loading: 2px track white .15, indicator 40% white .7 (MUI-linear-progress port); with stage_text (Satoshi 12 white .9): dimmed behind text to track white .08, indicator white .22, plus feathered black .38 elliptical scrim. Paused: centered 40% bar white .45 on track white .1. Idle hover: Satoshi 12 white .55×expand_t “Click to dictate” (drag label “Drag To Move”). Edge gradients black .9×expand_t (left 18%, right 15%). Tooltip 172×32 r12 gap 6; flash 32 r12 gap 6 dur 2.5s (max w 480, one line +16 per wrapped line up to 20 lines then elided, grows up, shrinks to fit 0.5 min scale, centred on the live pill width); transcript 28 r10 font 12 fade 3s+6/s rise 12; long-press ring (0.92,0.95,1.0) 0.45s hold 0.12s delay; drag inflate ×1.18 (stiffness 280); cancel button 18.

## Motion
Expand spring stiffness 320, critically damped (\`2 * sqrt(stiffness)\` in \`rust_pill_shared::spring\`). Wave phase 0.11 + 0.32×level/frame; level smoothing 0.18, decay 0.985/frame; loading 0.015/frame.

## States
idle collapsed / idle hover label / recording wave / loading bar / loading bar + stage text / paused bar / tooltip / flash / transcript / long-press ring / drag inflate.

## Accessibility
UNKNOWN: native surface — no ARIA/keyboard contract visible from the webview (verify with platform owners).

## Live-spec mapping
Expanded w/h, radius cap, active bg alpha live (recreated). Everything else patch-only: edit Rust constants + rebuild the pill process; payload shape in OverlaySyncSideEffects.
`,
  ],
  [
    "assistant-panel",
    `# Assistant panel — compact · expanded · typing (\`assistant-panel\`)

- Status: **recreated** — same native process as the pill; DOM recreation from exact PANEL_* constants.
- Source of truth: \`packages/rust_macos_pill/src/constants.rs\` (PANEL_*), \`draw.rs\` panel section.
- Used in: native overlay window (assistant_compact/expanded/typing).

## Purpose
Assistant transcript/permission/review surface above the pill.

## Visual tokens
compact 424 (window 452×144) · expanded 572 (600×282) · typing 572 high (600×362) · radius 24 · bg black .96 · border white .12 · margins top 14 bottom 10 · header 10/10 right 24, buttons 28 · content inset 24 · transcript top 56 · input 48 · perm card 68, buttons 80×26 gap 6 (first +16), fill white .08 border white .15 label 11 · cards fill white .06 border white .12 · review eyebrow Satoshi 11 bold white .5, hint 11 white .45, actions row 44 · review editor 128px high, multiline, wrapped, independently scrollable with a dark inset surface.

## Motion
The review editor follows the panel-open spring: it fades in with the panel and moves down from a 12px offset. Review actions remain fixed and reachable.

## States
compact/expanded/typing × transcript/permission/review; review text is loaded into an editable multiline surface; Enter inserts and Shift+Enter adds a line; scroll pads 12/12; keyboard button 32 gap 8.

## Accessibility
The review editor is a native multiline text control and remains keyboard-focusable; Escape cancels, Enter inserts and Shift+Enter adds a line. Screen-reader labelling and platform-specific accessibility tree behavior still require native verification.

## Live-spec mapping
Radius + bg alpha live (recreated). Editor height and position are geometry constants; edit Rust + rebuild. Hint/labels come from the desktop locale payload.`,
  ],
  [
    "audio-player-pill",
    `# AudioPlayerPill (\`audio-player-pill\`)

- Status: **recreated** — loads bytes from the transcription repo + WebAudio (repos/actions chain). Recreation copies layout/styles/bar math and reuses the real \`AudioPlaybackButton\` + \`AudioWaveformBars\`; playback is a simulated clock.
- Source of truth: \`${D}/components/transcriptions/AudioPlayerPill.tsx\`, \`${D}/components/transcriptions/AudioPlaybackButton.tsx\`, \`${D}/components/transcriptions/AudioWaveformBars.tsx\`, \`${D}/utils/audio-playback.utils.ts\`.
- Used in: \`${D}/components/transcriptions/TranscriptRow.tsx\`.

## Purpose
Inline recording playback with waveform + progress veil.

## Visual tokens
Flex row, radius 999, 1px divider border, level1, px 1 py .25, gap 1, maxWidth 236. Play/pause IconButton small p .5 inside \`MetalChrome variant="circle"\`, localized labels. Duration body2 secondary tnum minWidth 42. Waveform h 22 flex 1: bars width clamp 2–3 gap 2 count 24–120 (default 58 when unmeasured), radius spacing .25, primary.main, height 35+value×55%; veil level1 @.5 from progress% with \`transform: translateX(progress%)\` 150ms linear.

## Motion
Veil \`transform: translateX(progress%)\` \`duration.fast\` (150ms) linear (disabled under \`prefers-reduced-motion\`); play/pause icon morph uses \`springPop\`. ResizeObserver recomputes count/width.

## States
idle / playing / paused / ended (reset) / disabled / null duration (“0:00”) / error → error snackbar (store path, not simulated).

## Accessibility
Play/pause has localized aria-labels; waveform exposes \`role="slider"\` with \`aria-valuemin\`, \`aria-valuemax\`, \`aria-valuenow\`, and localized \`aria-label\`.

## Live-spec mapping
Max width live (recreated). Bar math patch-only: edit \`AudioPlayerPill.tsx\` / \`audio-playback.utils.ts\` → TranscriptRow. NOTE: bar outline here is a seeded PRNG keyed by id; production derives it from content (buildWaveformOutline).
`,
  ],
  [
    "tool-permission",
    `# ToolPermissionPrompt · ToolPermissionCard (\`tool-permission\`)

- Status: **recreated** — store-bound (toolInfoById) + actions (resolveToolPermission/setToolAlwaysAllow). Recreation copies both variants’ sx verbatim; real ToolParamsTooltip inside.
- Source of truth: \`${D}/components/common/ToolPermissionPrompt.tsx\`, \`${D}/components/chats/ToolPermissionCard.tsx\`.
- Used in: ToolPermissionCard (chat tool queue).

## Purpose
Allow/deny/always-allow prompt for assistant tool calls, inline in chat or overlaid.

## Visual tokens
Default: row stack, card maxWidth 75% px 2 py 1.5 radius 8, 1px primary.main border, paper fill; title body2/600 + params tooltip + status chip (success/error) when resolved; reason caption secondary; pending chips: Deny outlined, Allow primary, Always-allow outlined borderless. Overlay: px 1.5 py 1 radius 8, white .2 border, white .06 fill; title 13/600 white .92 + 14px tooltip; reason 12 white .5; right-aligned buttons mt .75 firing on mouse-down: Deny (bordered), Allow (white-filled black text), Always allow (ghost); OverlayButton 12/500 px1 py.25, hover white .08 (ghost) / .85 (filled).

## Motion
None (instant mount; hover fills only).

## States
pending / allowed / denied × default / overlay; reason present/absent.

## Accessibility
Real Chips/buttons with localized labels; overlay buttons are \`<button>\` with mouse-down activation (keyboard path: verify focus/Enter behavior).

## Live-spec mapping
Docs-only recreation. Persist: edit \`ToolPermissionPrompt.tsx\` → ToolPermissionCard.
`,
  ],
  [
    "tone-select",
    `# ToneSelect · TranscriptionToneMenu (\`tone-select\`)

- Status: **recreated slice** — store/action-bound (tone CRUD, prefs). Recreation copies the render code; fixture tones; menus compose the REAL MenuPopoverBuilder + ListTile.
- Source of truth: \`${D}/components/tones/ToneSelect.tsx\`, \`${D}/components/transcriptions/TranscriptionToneMenu.tsx\`.
- Used in: AppStylingLayout, AppStylingRow, TranscriptionToneMenu.

## Purpose
Style picker (select + row-menu variants) with create/edit affordances.

## Visual tokens
FormControl + displayEmpty Select; “New style” row (Add small); tone rows: name + global Public tooltip (“cannot be edited”) or Edit IconButton (stops propagation, closes menu, opens editor dialog); system tones show neither; empty value renders “Default” / “Default ({toneName})”.

## Motion
MUI select/menu motion; sorted ids via getSortedToneIds.

## States
empty default / selected / disabled / global/system/custom rows / menu open-closed.

## Accessibility
MUI select semantics + labels; per-row edit buttons stop propagation (verify focus return after dialog).

## Live-spec mapping
Docs-only slice. Radii/motion follow popover-menu + list-tile + text-field specs (live there). Persist: edit \`ToneSelect.tsx\` → styling + transcription call sites.
`,
  ],
  [
    "mic-check",
    `# MicrophoneSelector · MicrophoneTester (\`mic-check\`)

- Status: **recreated slice** — native device enumeration via @maus-inc/desktop-native-apis (tauri invoke) is unavailable in a browser. Recreation copies render code; fixtures; REAL AudioWaveform in the tester.
- Source of truth: \`${D}/components/microphone/MicrophoneSelector.tsx\`, \`MicrophoneTester.tsx\`.
- Used in: MicCheckForm, MicrophoneDialog.

## Purpose
Device picker + live input test.

## Visual tokens
Stack spacing 1.5; fullWidth small FormControl + “Microphone” label; Automatic row + Recommended filled chip; divider my .5; device rows: label + unavailable (warning caption) / caution (secondary caption) + Default (primary outlined) / Caution (warning outlined) chips; Refresh text button + 18px spinner; error Alert.

## Motion
MUI select/menu; spinner while enumerating.

## States
default / loading / error / disabled / unavailable + caution devices / tester waveform live.

## Accessibility
Labelled select; status captions are text (verify live-region for enumeration state).

## Live-spec mapping
Docs-only slice. Persist: edit \`MicrophoneSelector.tsx\` → MicCheckForm + MicrophoneDialog. Waveform physics: see waveform spec.
`,
  ],
  [
    "rolling-number",
    `# RollingNumber · Home metric odometer (\`rolling-number\`)

- Status: **reused**. The real component and the real motion tokens.
- Source of truth: \`${D}/components/common/RollingNumber.tsx\`, \`${D}/styles/motion.ts\` (odometer, odometerRoll, odometerRollEase, odometerWheelEase), \`${D}/styles/a11y.ts\` (visuallyHidden).
- Used in: \`${D}/components/home/HomeAnalyticsGrid.tsx\` for Day streak, Words this month, Words total, and Average dictation speed.

## Purpose
Show a Home metric that changed while the dashboard was out of sight, then roll
each changed digit position to the new value in the direction it moved. The
previous value stays on screen until the change settles, so a brief refresh
does not flash intermediate numbers.

## Visual tokens
- \`settleMs\` 1400ms: quiet window before a changed metric starts rolling.
- \`rollSeconds\` 0.22s: a one-step wheel's travel, the Bencho Time Scrubber transition.
- \`stepSeconds\` 0.06s: extra travel for each further step, so the wheel keeps a steady speed.
- \`maxRollSeconds\` 0.9s: the longest a single wheel may take.
- \`staggerSeconds\` 0.07s: right-to-left start offset, so the least significant changed digit leads.
- \`commitBufferMs\` 180ms: slack between the last wheel landing and the snapshot commit, so the overshoot settles first.
- \`blurPx\` 2: the smear a rolling strip carries while it travels, peaking mid-roll and settling to sharp as the roll lands (the blur envelope spans the same step-scaled duration as the travel).
- Digit width \`1ch\`: wheel viewport, matched to the tabular-nums digit advance.
- Window height \`1.5em\` with a \`-0.25em\` vertical margin: the column reads as a 1em line, neighbours sit outside the window at rest, and a mask fades the top and bottom 30% so digits arrive and leave through a fade. Cells are 1.5em with the glyph centred.

The component inherits the surrounding type. Home uses Typography h5 with
\`fontVariantNumeric: tabular-nums\`, so every digit has the same advance.

## Motion
The wheel travels on \`odometerWheelEase\` (cubic-bezier 0.24, 1.34, 0.38, 1),
after the Bencho Time Scrubber digit, so it passes its detent and settles back
instead of stopping dead, and the strip smears with a 2px blur over 260ms while
it moves. Settled digits render in the same window boxes as rolling ones, so the
snapshot commit after a roll changes no geometry. The outer width
still uses \`odometerRollEase\` (0.45, 0, 0.1, 1). A wheel
whose value moves several steps takes longer than a one-step wheel, so a 7-step
tens digit does not blur past while a 1-step hundreds digit crawls. Only digits
whose glyph changed animate, and the changed digits cascade right to left: the
units lead and the higher places follow. Separators never rotate; they ride with
the digit on their left and enter or leave with it when a leading digit changes,
so a thousands separator is never dropped in place. Each wheel renders only the
glyphs between the old and new value, in travel order, so 9 to 0 keeps moving
upward instead of snapping back. Reduced motion renders the settled value with no
wheels.

## States
static / rolling up / rolling down / entering / leaving / placeholder when the
metric is unavailable.

## Accessibility
The visible wheels are \`aria-hidden\`. The settled formatted value is rendered
once in a visually hidden span, so a screen reader hears the final value and
never an intermediate one. There is no live region.

## Live-spec mapping
Persist motion values in \`${D}/styles/motion.ts\` (odometer, odometerRoll,
odometerRollEase, odometerWheelEase) and the
strip logic in \`RollingNumber.tsx\`. The Home snapshot and settle timing live in
\`${D}/components/home/useHomeMetricDisplay.ts\` and \`${D}/state/home.state.ts\`.
`,
  ],
  [
    "backup-flow",
    `# Create backup · restore · clear local data (\`backup-flow\`)

- Status: **recreated**. The step rail, notices, summary, archive card and operation stage are the real shared components; the dialog shell is a local Frame with Paper, and the data is fixture.
- Source of truth: \`${D}/components/settings/CreateBackupDialog.tsx\`, \`${D}/components/settings/RestoreBackupDialog.tsx\`, \`${D}/components/settings/ClearLocalDataDialog.tsx\`, \`${D}/components/settings/BackupDialogShell.tsx\`, \`${D}/components/settings/BackupFlow.tsx\`, \`${D}/components/settings/BackupSummary.tsx\`, \`${D}/components/settings/BackupDialogFields.tsx\`.
- Used in: \`${D}/components/settings/pages/PrivacyDataSettingsPage.tsx\` opens the create, restore and clear flows.

## Purpose
One frame and one vocabulary for the three destructive or portable data actions. The person sees the same chrome, the same step rail and the same inventory before creating an archive and before replacing a profile with it.

## Visual tokens
- Dialog: MUI \`Dialog fullWidth maxWidth="sm"\` (600px), theme paper radius 14px, \`DialogTitle\` with close button.
- Step rail: 18px circles, \`labelSmall\` 12px, completed step shows a 12px check at 1.9 stroke, active step is ink, upcoming step is secondary.
- Body: \`BackupFlowHeader\` title \`titleMedium\` 17px, description \`body2\` 13.5px secondary; stack spacing 24px.
- Group label: \`labelSmall\` 12px, 600, secondary. It names a decision without competing with the step heading.
- Notice: 1px divider border, theme radius 1 (14px), \`level1\` fill; title \`titleSmall\` 15px, body \`body2\` 13.5px. Tones: info, success, warning, error.
- Summary card: \`level2\` surface, 1px divider border, theme radius 1 (14px), padding 16px sides and 12px top and bottom. Header title \`titleSmall\` 15px, group labels \`labelSmall\` 12px, rows \`bodySmall\` 13px, values 600 with tabular numerals. The archive header sits above a divider.
- Footer: \`DialogActions\` with 24px horizontal padding, 16px vertical padding when the restore confirmation is present; hint is \`caption\` 11px secondary, actions right aligned.
- Restore review confirmation: the typed phrase lives in the footer above the actions, so it stays visible while the body scrolls at short viewports.

## Motion
Dialog enter 250ms and exit 180ms through the theme transitions. Step changes swap content without a slide. Reduced motion follows the global MUI and app motion rules.

## States
Create: destination, password, progress, result, cancelled, error. Restore: open, review, progress, restart required, error. Clear: idle, busy, recovery required, error. Each state keeps the same shell and footer placement.

## Accessibility
Focus moves to the new body heading when a step changes and to the operation heading when a run starts. The step rail exposes its labels and the active step, the close button has a name, the destructive button keeps its label while busy, and the typed confirmation is associated with its instruction.

## Live-spec mapping
The 600px width and 18px radius are theme-driven. Everything else is patch-only: the shell in \`BackupDialogShell.tsx\`, the rail, notices and operation stage in \`BackupFlow.tsx\`, the inventory in \`BackupSummary.tsx\`, and the per-flow bodies in the three dialog files.
`,
  ],
  [
    "scroll-area",
    `# ScrollArea · overlay scrollbar (\`scroll-area\`)

- Status: **reused**. Renders the real \`${D}/components/common/ScrollArea.tsx\` with the \`useOverlayScrollbar\` engine.
- Source of truth: \`${D}/components/common/ScrollArea.tsx\`, \`${D}/components/common/overlayScrollbar.ts\`.
- Used in: \`${D}/components/dashboard/DashboardPage.tsx\`, \`${D}/components/dashboard/DashboardMenu.tsx\`, \`${D}/components/onboarding/OnboardingCommon.tsx\`, \`${D}/components/common/CollapsingHeaderPage.tsx\`.

## Purpose
A page-level scroll container with a quiet, auto-hiding scrollbar. The viewport keeps native scrolling (wheel, keys, touch). The native bar is hidden and a thumb is drawn in a lane reserved beside the content, so the bar never sits on top of the content and the content never reflows when the thumb fades. The lane is reserved only while the content overflows, so a short page carries no empty gutter.

## Visual tokens
| Token | Value |
| --- | --- |
| Reserved lane | \`SCROLLBAR_LANE_WIDTH\` = 12px, shrinks to 0 while the content fits |
| Thumb | \`SCROLLBAR_THUMB_WIDTH\` = 6px, radius 3px, centred in the lane |
| Thumb tone | \`color-mix(in srgb, text.primary 50%, transparent)\`, +12 on lane hover, +18 on thumb hover; measured 4.85:1 dark / 3.20:1 light |

## Motion
The thumb fades in on scroll, on pointer proximity to the lane, and while dragging, and hides after \`hideDelay\` (1000ms) idle. Reduced motion disables the opacity and colour transitions.

## States
\`data-scrollbar-visible\` (thumb opacity), \`data-scrollbar-hover\` (thumb brighten), \`data-scrollbar-scrollable\` (lane reserved). The thumb reveals on scroll and drags to scroll; the wheel is forwarded when it lands over the lane.

## Accessibility
Native wheel, keys and touch scroll the viewport, so the scrollbar never removes a keyboard or assistive path. The thumb is pointer-only and the lane carries the 3:1 non-text contrast floor when revealed.

## Live-spec mapping
Lane width (12px) is patch-only. Hide delay (1000ms) is a source setting. To change the lane width, edit \`SCROLLBAR_LANE_WIDTH\`; to change the hide delay, edit the \`hideDelay\` default in the two common files.
`,
  ],
];

// The specs are markdown that `format:check` covers, so the generator formats its
// own output. Without this a regenerated spec differs from the committed one by
// heading spacing, table padding and the trailing newline.
const rendered = await Promise.all(
  SPECS.map(async ([id, md]) => {
    const file = join(root, `${id}.md`);
    const formatted = await prettier.format(md, {
      parser: "markdown",
      filepath: file,
    });
    return [file, formatted];
  }),
);
for (const [file, text] of rendered) writeFileSync(file, text);
console.log(`wrote ${SPECS.length} spec files to ${root}`);

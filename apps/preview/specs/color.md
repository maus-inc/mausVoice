# Color · surface ladder & accents (`color`)

- Status: **reused** — rendered from `apps/desktop/src/styles/palette.ts` + `apps/desktop/src/theme.ts` colorSchemes.
- Source of truth: `apps/desktop/src/styles/palette.ts`, `apps/desktop/src/theme.ts` (colorSchemes), `apps/desktop/src/mui.d.ts` (level0–3, chrome/chromeHover/chromeActive/onChrome).
- Used in: every themed surface (global).

## Purpose

The 4-tier surface ladder and silver/ink accent. Light uses silver-white surfaces; dark stays neutral onyx. Elevation reads from luminance and hairlines.

## Visual tokens

| Token                           | Light                           | Dark                                           |
| ------------------------------- | ------------------------------- | ---------------------------------------------- |
| level0 (canvas)                 | `#F3F4F6`                       | `#0C0C0D`                                      |
| level1 (surface)                | `#FFFFFF`                       | `#161617`                                      |
| level2 (raised)                 | `#E9EBEE`                       | `#1F1F21`                                      |
| level3 (elevated)               | `#DADDE1`                       | `#2A2A2C`                                      |
| primary.main (CTA)              | `#1C1D20` inkSolid.base         | `#FFFFFF` chalkSolid.base                      |
| chrome accent                   | `#444850`                       | `#C4C0B8`                                      |
| text primary/secondary/disabled | `#1C1D20` / ink(.66) / ink(.36) | `rgb(242,241,238)` / onDark(.64) / onDark(.38) |
| divider                         | ink(.08)                        | highlight(.08)                                 |
| inkSolid raised/pressed         | `#2A2C30` / `#111214`           | Not applicable                                 |
| chalkSolid raised/pressed       | Not applicable                  | `#F2F0EC` / `#FFFFFF`                          |

`surfaceAlpha(hex, α)` builds translucent chrome from the same hex so faces never drift. `gold` is reward-only (inactive); `red` destructive-only.

## Motion

Pointer-initiated choices crossfade through the scoped theme transition. Keyboard choices, startup and system changes snap; reduced motion disables the transition.

## States

Light / dark / system (via `useColorScheme`, storage key `mui-mode`).

## Accessibility

Status vocabulary must be semantic, never color-only (DESIGN.md). Text ramps keep contrast without pure black/white extremes.

## Live-spec mapping

Each ladder/accent field targets the MUI CSS variable (`--app-palette-*`) for its scheme. Edits recolor every themed instance site-wide. To persist: edit `styles/palette.ts` (ladder/ink/accent) or `theme.ts` (chromeHover/chromeActive), affecting every file in the app.

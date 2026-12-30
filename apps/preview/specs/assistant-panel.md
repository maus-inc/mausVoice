# Assistant panel — compact · expanded · typing (`assistant-panel`)

- Status: **recreated** — same native process as the pill; DOM recreation from exact PANEL_* constants.
- Source of truth: `packages/rust_pill_shared/src/panel.rs` (PANEL_*), `packages/rust_macos_pill/src/draw.rs` panel section.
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

Radius + bg alpha live (recreated). Editor height and position are geometry constants; edit Rust + rebuild. Hint/labels come from the desktop locale payload.

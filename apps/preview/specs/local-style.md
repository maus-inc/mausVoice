# LocalStyleProfilesSettings (`local-style`)

- Status: **reused**: the demo renders the real `LocalStyleProfilesSettings` from `apps/desktop/src/components/settings/LocalStyleProfilesSettings.tsx`.
- Source of truth: `apps/desktop/src/components/settings/LocalStyleProfilesSettings.tsx` over the shared `SettingRow` / `SettingCard` chassis.
- Used in: `apps/desktop/src/components/settings/AIPostProcessingConfiguration.tsx`, the Local panel of the AI post-processing dialog.

## Purpose

The on-device style editor. It tunes one style at a time, a built-in style or a custom local profile, and previews the result beside the controls so a setting's effect is visible without leaving the dialog. Everything it edits runs locally: no provider, no network call.

## Visual tokens

Wrapper: `container-type: inline-size` with `container-name: local-style-panel`. Grid: one column at `gap: 3` (24px); at `@container local-style-panel (min-width: 820px)` the tracks become `minmax(0, 1fr) 300px`. The preview sits in column 2, row 1 with `position: sticky; top: 0`; it leads in the DOM, so the stacked layout reads and tabs through the result before the controls. Cards are `SettingGroup surface="flat"` on the dialog paper face, radius 14 from the shared card, hairlines between rows. Tabs: `labelMedium`, `min-height: 0`, `py: 1`, `px: 0`, `mr: 3`, 2px `text.primary` indicator, selected label `text.primary` and the rest `text.secondary`. The override marker is a 6px dot 6px clear of the tab label. Preview result: a removed token is `text.secondary` with a line-through, an added token is `text.primary` with a 1px underline, and the count sits in `labelSmall`.

## Motion

`AnimateSwitch` swaps the API, Local and Off panels. The sticky preview column does not animate. Rows keep the shared hover and focus transitions.

## States

Built-in style / custom profile (name, base style, delete) / overrides present (Reset to defaults, per-section marker, Reset section) / profile limit reached (New profile disabled, explained in text) / delete confirmation. Preview: English only, blank sample, cleanup that keeps the original text, unchanged, capitals and sentence marks only, a sample too long to diff, and an edited sample with Restore sample.

## Accessibility

Tabs carry `id`, `aria-controls` and `aria-labelledby` to their panels, and an unselected panel is `hidden`. Switches are named by the row title through `aria-labelledby` and described through `aria-describedby`. The override dot is `aria-hidden` and paired with a visually hidden "customized" label inside the tab. The change count is a polite `role="status"`. Focus is visible on every control: 2px outline at offset 2 on buttons and switches, a 2px border swap on the outlined selects and fields.

## Live-spec mapping

Patch-only: the container query, the 300px preview track and the sticky placement are constants in `LocalStyleProfilesSettings.tsx`. The rows, selects and switches follow the shared chassis, so a change there moves this panel too.

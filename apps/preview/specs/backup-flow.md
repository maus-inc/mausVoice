# Create backup · restore · clear local data (`backup-flow`)

- Status: **recreated**. The step rail, notices, summary, archive card and operation stage are the real shared components; the dialog shell is a local Frame with Paper, and the data is fixture.
- Source of truth: `apps/desktop/src/components/settings/CreateBackupDialog.tsx`, `apps/desktop/src/components/settings/RestoreBackupDialog.tsx`, `apps/desktop/src/components/settings/ClearLocalDataDialog.tsx`, `apps/desktop/src/components/settings/BackupDialogShell.tsx`, `apps/desktop/src/components/settings/BackupFlow.tsx`, `apps/desktop/src/components/settings/BackupSummary.tsx`, `apps/desktop/src/components/settings/BackupDialogFields.tsx`.
- Used in: `apps/desktop/src/components/settings/pages/PrivacyDataSettingsPage.tsx` opens the create, restore and clear flows.

## Purpose

One frame and one vocabulary for the three destructive or portable data actions. The person sees the same chrome, the same step rail and the same inventory before creating an archive and before replacing a profile with it.

## Visual tokens

- Dialog: MUI `Dialog fullWidth maxWidth="sm"` (600px), theme paper radius 14px, `DialogTitle` with close button.
- Step rail: 18px circles, `labelSmall` 12px, completed step shows a 12px check at 1.9 stroke, active step is ink, upcoming step is secondary.
- Body: `BackupFlowHeader` title `titleMedium` 17px, description `body2` 13.5px secondary; stack spacing 24px.
- Group label: `labelSmall` 12px, 600, secondary. It names a decision without competing with the step heading.
- Notice: 1px divider border, theme radius 1 (14px), `level1` fill; title `titleSmall` 15px, body `body2` 13.5px. Tones: info, success, warning, error.
- Summary card: `level2` surface, 1px divider border, theme radius 1 (14px), padding 16px sides and 12px top and bottom. Header title `titleSmall` 15px, group labels `labelSmall` 12px, rows `bodySmall` 13px, values 600 with tabular numerals. The archive header sits above a divider.
- Footer: `DialogActions` with 24px horizontal padding, 16px vertical padding when the restore confirmation is present; hint is `caption` 11px secondary, actions right aligned.
- Restore review confirmation: the typed phrase lives in the footer above the actions, so it stays visible while the body scrolls at short viewports.

## Motion

Dialog enter 250ms and exit 180ms through the theme transitions. Step changes swap content without a slide. Reduced motion follows the global MUI and app motion rules.

## States

Create: destination, password, progress, result, cancelled, error. Restore: open, review, progress, restart required, error. Clear: idle, busy, recovery required, error. Each state keeps the same shell and footer placement.

## Accessibility

Focus moves to the new body heading when a step changes and to the operation heading when a run starts. The step rail exposes its labels and the active step, the close button has a name, the destructive button keeps its label while busy, and the typed confirmation is associated with its instruction.

## Live-spec mapping

The 600px width and 18px radius are theme-driven. Everything else is patch-only: the shell in `BackupDialogShell.tsx`, the rail, notices and operation stage in `BackupFlow.tsx`, the inventory in `BackupSummary.tsx`, and the per-flow bodies in the three dialog files.

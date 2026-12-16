---
title: "Back up and restore your profile"
description: "Move your mausVoice profile to another computer as one encrypted file."
sidebar:
  order: 13
---

Open **Settings → Privacy and data → Backup and restore** to create or restore a portable profile. A backup is one file with the `.mvbackup` extension. The file is encrypted with a password you choose, and the same file works on macOS, Windows, and Linux.

## Supported platforms

The same `.mvbackup` file restores on every platform that CI builds and ships an installer for:

| Platform | CI verification |
| --- | --- |
| macOS (universal) | `Build Desktop (macOS)` in `.github/workflows/build-desktop.yml` |
| Windows x64 | `Build Desktop (Windows (x64))` in `.github/workflows/build-desktop.yml` |
| Windows ARM64 | `Build Desktop (Windows (ARM64))` in `.github/workflows/build-desktop.yml` |
| Linux x64 | `Build Desktop (Linux (x64))` in `.github/workflows/build-desktop.yml` |
| Linux ARM64 | `Build Desktop (Linux (ARM64))` in `.github/workflows/build-desktop.yml` |

A platform that has no installer job is not a supported restore target.

## What a backup contains

A backup carries the local profile:

- The SQLite database, which holds transcription history, chat conversations, dictionary terms, writing styles, hotkeys, app targets, daily activity, and preferences.
- Managed transcription recordings.
- Managed storage assets, such as images the app keeps for you.
- Browser preferences the app stores outside the database, including theme, onboarding state, and per-tool approvals.
- Stored API keys, when mausVoice can decrypt them on the source computer.
- The OpenClaw gateway token.
- Paired remote devices and their shared secrets.
- Downloaded transcription models, when you leave **Include downloaded models** on.

The signed-in session and Firebase authentication keys are not part of the backup. Sign in again after restoring on another computer.

These items stay out of the archive on purpose:

- Application logs, crash reports, and diagnostics.
- Runtime caches and temporary files.
- An active recording or a recording that has not been saved yet.
- Operating system permission grants.

## Encryption and the password

mausVoice writes a ZIP payload and encrypts the whole payload with [age](https://age-encryption.org/). The password goes through scrypt key derivation inside age. The archive is authenticated, so a changed byte or a wrong password fails before any profile data is read.

Choose at least eight characters. There is no recovery path for the password. If you lose it, the backup cannot be opened, and mausVoice cannot reset it for you. Store the password in a password manager, separate from the backup file.

## Create a backup

1. Choose where to save the file.
2. Decide whether to include downloaded models. Models can be several gigabytes. If you leave them out, mausVoice downloads them again after restoring.
3. Enter the password twice.
4. Select **Create backup**.

The dialog shows progress and then reports the file path, size, and item counts. Use **Show in folder** to open the saved file, or **Create another** to make a second backup without closing the dialog. It warns how many recordings were already missing and lists API keys that could not be decrypted on this computer.

## Restore a backup

1. Choose the `.mvbackup` file and enter its password.
2. Select **Check backup**. mausVoice decrypts the archive and shows what it contains, the creation date, the source platform, and any compatibility warnings. If you picked the wrong file, select **Change file** to return to the file step; the password you entered stays in place.
3. Type `restore` to confirm.
4. Select **Restore this backup**.

mausVoice records the file size, modification time, and SHA-256 when it checks the backup. Restore refuses the file if any of those changed after the check, so replace the archive with the one you inspected instead of editing it in place.

Restore replaces the current profile. mausVoice stops the key listener and any active recording first. It validates the database inside the archive before it changes anything on disk. If a step fails, it rolls the previous profile back and reports the error. If the database and folders were replaced but the browser state could not be applied, mausVoice rolls the previous profile back and reloads it, so the database and browser state stay in step.

Stored API keys are decrypted from the archive and re-encrypted with the destination computer's local key. A key that could not be decrypted on the source computer is listed before the restore and must be entered again afterward.

## If a restore is interrupted

A restore takes a snapshot of the current profile before it changes the database or any managed folder. If the app stops before the restore is recorded as applied, the next launch restores the database from the snapshot before it opens the database. Browser settings depend on where the stop happens. If the app stops after the restored browser settings are written but before they are marked committed, the next launch also restores the previous browser settings. If the app stops after they are marked committed but before the restore is recorded as applied, the next launch still rolls back the native profile, so the previous database and browser settings both return. Until the restore is recorded as applied, the browser snapshot remains the recovery source even after it is marked committed. Open the backup again to finish the restore. If the app stops after the restore is recorded as applied, the restored profile is already committed and the next launch keeps it.

The snapshot lives in the app data directory under `backup-work/recovery/`. mausVoice removes it after a successful restore or a successful rollback. If both the restore and the automatic rollback fail, the folder is kept and the error names its path so you can recover the database and managed files by hand.

## Backup format and compatibility

A `.mvbackup` file is a ZIP payload inside an age-encrypted stream. The payload has a JSON manifest at `manifest.json` with the format name, format version, minimum restore version, app version, source platform, creation time, included categories, file inventory, SHA-256 hashes, database schema version, and recording associations. Paths inside the payload are relative and use forward slashes, so the same file works on every desktop platform.

The archive format version is separate from the SQLite schema version. A backup from an older mausVoice release opens its database through the normal migration path. A backup with a newer format version or a newer database schema than this release supports is rejected before the current profile is touched.

## Platform notes

The archive uses its own names for the managed folders and does not rely on the source computer's folder layout. Recordings, assets, and models are restored into the destination app's managed folders, and transcription recording paths are relinked to the new location.

Downloaded models can be several gigabytes, so leave them out when you need a smaller file. mausVoice downloads them again after the restore. A backup password is limited to 1024 characters.

## Related pages

- [Clear local data](../clear-local-data/)
- [Data locations](../../reference/data-locations/)
- [API key encryption](../../privacy-security/api-key-encryption/)

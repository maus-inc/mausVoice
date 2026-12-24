---
title: "Settings map"
description: "Locate every configuration area in the current desktop app."
sidebar:
  order: 1
---

Open **Settings** from the bottom of the left navigation rail. Most controls save as you change them. Some dialogs, including the profile editor, language shortcuts, and API key forms, use explicit **Save** and **Cancel** buttons. The settings surface has a search field at the top that matches setting names, section names, common synonyms, and provider names (for example, searching "AssemblyAI", "Claude", or "Ollama" finds the row where that provider is chosen), and every match jumps straight to its row. Provider-dependent results appear once their API keys have loaded. A provider-dependent deep link that is still resolving after navigation shows its loading, retry, or unavailable state when the row cannot be shown.

A rail on the left lists the eight sections and stays put while you read a page. Each section is its own page, so a long list never buries the section you want next:

1. Overview
2. Dictation
3. AI and models
4. Shortcuts
5. Appearance
6. Privacy and data
7. System
8. Account

Two sections carry a nested subsection: **Input permissions** sits inside System, and **Danger zone** sits inside Account.

## Overview

The overview brings frequently used shortcuts and the currently selected models together, with links to their full settings. Shortcut summaries wait for saved bindings to load and offer a retry if loading fails. They show the primary binding, including an explicitly cleared one.

Each model row reports the task's current setup. Local post-processing reads **Local engine** with **On this computer**, while local transcription names the selected model with the same location. A task that dispatches to a provider names that provider. A hosted provider adds **Cloud**, a loopback endpoint adds **On this computer**, and an endpoint the app cannot place adds no location. A task that is off reads **Off**. The row follows a mode switch in the open window, and the stored mode survives a restart.

## Dictation

- **Microphone** selects a capture device and tests it.
- **Audio** controls the start and stop interaction chime and the system-playback dim level during recording.
- **Dictation language** chooses the primary recognition language. Additional-language shortcuts are managed in the language dialog.
- **Multiple languages** gives each configured language its own hotkey.
- **Spoken commands** toggles hands-free formatting commands such as new line and punctuation. They are on by default.
- **Silence hallucination filter** drops confident output whose own audio is silent.
- **Switch style while dictating** enables cycling styles with the arrow keys mid-recording.
- **Text insertion options** chooses paste or simulated typing globally and per detected application.
- **Real-time output** inserts committed speech segments while you are still recording. See [Real-time output](../using-mausvoice/real-time-output/) for the full set of conditions.
- **Review before insert** opens the pill's editable panel after processing and before insertion. See [Text insertion options](../using-mausvoice/text-insertion/).
- **Dictation limit (minutes)** caps one recording, where `0` means no timer. The row shows for the current Local and API transcription modes.
- **Hands-free output delay (seconds)** sets how long the app waits after you stop speaking before delivering hands-free output.
- **Voice typing tip** shows a gentle, non-modal reminder to try voice typing after sustained manual typing in standard text fields without reading typed text, field values, or clipboard contents. Selecting **No thanks** after ten seconds snoozes the reminder for one hour, and five selections of **No thanks** within seven days turn the reminder off automatically until you re-enable it here.

## AI and models

- **Deepgram API key** and **Groq API key** are quick credential forms for fast streaming transcription and generative post-processing respectively. Each row leads with that provider's own brand mark.
- **AI transcription** chooses Local or API processing, the local model and device, or a task-compatible provider record. Gladia records expose `solaria-1` and support live plus batch and import transcription.
- **AI post processing** chooses API, Local, or Off and, for API, a generative provider record. Local runs the on-device writing engine for every supported dictation length and never calls a provider. While it is off, the section says the built-in styles still run on this computer and that custom styles need a provider.
- **Local style profiles** appear while Local is selected. Each built-in writing style can be tuned, Verbatim stays unchanged, and you can create named local profiles that join the style picker.
- **Fast styling for short dictations** appears only while API is selected. It decides whether a short dictation skips the provider call. In Local mode the provider is not called at all, and with post-processing off there is no provider call to skip, so the switch is hidden.
- **Assistant mode** is the command and chat workflow, with a separate provider, shortcut, feature switch, and optional power mode.
- **Styling mode** selects **Based on app** or **Manual**.
- **Automatic style loading** loads the style assigned to the app that was focused when dictation began, in Manual styling mode.

A credential can appear for more than one task only when its provider supports that task, so selecting a transcription key does not also select it for post-processing or Assistant mode.

Everywhere a provider is named (the provider menu on a key form, the key cards, the Overview model rows, and the audio-disclosure sentence), it is shown with its own brand mark in the provider's published colours. The mark identifies who the row is about; it is not a badge for where the work happens, and providers without a published mark are named in text alone.

## Shortcuts

- **Hotkey shortcuts** configures the hold-to-dictate, cancel, open chat, add-to-dictionary, Assistant, and manual-style actions. Two of them belong to Assistant mode: while the switch is off they stay listed and say that the switch is needed. **Open chat** then opens the setting that turns the feature on, while the Assistant hold key stays idle until the switch is on, because a hold gesture is not the place to move someone to another page.
- **Style hotkeys** binds direct keys to individual writing styles.

## Appearance

- **Dictation pill visibility** chooses **Persistent**, **While active**, or **Hidden**.
- **Pill placement** anchors the dictation pill to the top or bottom of the screen and defaults to bottom. Windows only for now; the setting is hidden on macOS and Linux until their native pills support repositioning.
- **Pill position** is not a setting. The pill remembers where you dragged it and returns there on the next launch. If that display is no longer connected, the pill moves to the closest equivalent place on a display that is connected: the panel that took over its place in the layout when one did, otherwise the panel nearest the old spot. It falls back to the default spot only when no display is reported at all. Dragging the pill is the only way to change it. On Wayland the compositor owns window placement and there is no position to read, so the pill keeps its default placement there.
- **Reset pill position** chooses which display the tray's reset action returns to. **Current monitor** is the one holding the pill, and **Cursor monitor** is the one holding the pointer. It does not move the pill immediately.
- **Show menu bar icon** controls the tray or menu-bar icon. Keep another reliable way to open the app before hiding it.
- **Streak celebrations** controls the flame and firework animation in the pill. It does not change stored transcription content.

## Privacy and data

- **Where your dictation audio goes** discloses which audio reaches which cloud provider.
- **ElevenLabs keyterms** controls whether your glossary is sent to ElevenLabs as keyterms, which affects billing.
- **Incognito mode** prevents new history rows and managed audio snapshots. **Include incognito in stats** appears while it is on.
- **Preserve audio on failure** keeps the recording when transcription fails.
- **Auto-learn dictionary** adds words from History corrections to your glossary automatically.
- **Learn from corrections** watches the target app after a dictation lands and offers a correction you can accept or ignore.
- **Create a backup** saves the profile as one password-encrypted `.mvbackup` file. The dialog reports the saved path, size, item counts, and any keys that could not be carried over. See [back up and restore](../backup-and-restore/).
- **Restore from a backup** inspects an archive before replacing the current profile, then asks you to type `restore`. Read the [backup guide](../backup-and-restore/) before using it.
- **Multi-device** opens the receiver, pairing, and routing controls. Microphone audio is never routed to the receiver.

## System

- **Start on system startup** toggles operating-system auto-launch. A launch from it keeps the dashboard hidden and leaves the tray or menu-bar icon to open it, unless **Show menu bar icon** in Appearance is off, in which case the dashboard is shown instead. Opening mausVoice again from the taskbar, the Dock, the desktop or the application menu brings the dashboard you already have to the front instead of starting a second one, and that holds while the background launch is still starting up. An auto-launch that arrives while mausVoice is already running leaves the dashboard as it is.
- **Start minimized** opens mausVoice without the dashboard and leaves the tray or menu-bar icon as the way back in; launching mausVoice again also brings the window back. It is separate from **Start on system startup**: that one decides whether the operating system launches mausVoice, this one decides whether a launch shows the dashboard, so either can be on without the other, and turning this one off does not make an auto-start launch show the dashboard. It applies to the next launch. While **Show menu bar icon** in Appearance is off, the saved value is kept but overridden: a hidden dashboard would have no tray item to reopen it, so mausVoice opens the dashboard, and turning the icon back on makes Start minimized apply again from the next launch.
- **Always run as administrator** on Windows makes the app ask for elevation at the next launch. If you decline, a dialog offers to continue without elevation or to close the app.
- **Input permissions** runs a platform-specific helper: uinput or udev setup on Linux, administrator-assisted input capture on Windows, and Accessibility plus Microphone requests on macOS.
- **Configure input permissions** re-runs that helper. The app may ask you to restart, or Windows may relaunch it after elevation. Only one setup prompt runs at a time, even if you leave and return to System.
- **Diagnostics** shows platform paths and exports a support bundle.
- **Automatically show updates** controls whether the update window opens when a newer version is detected.
- **Software update** shows the running version, when the app last checked, and a **Check now** button.
- **Update channel** chooses **Stable** or **Beta**. A beta client receives prereleases on the beta channel until you switch back. See [Software updates](../getting-started/updates/).
- **Terms & conditions** opens the repository's AGPL license.

## Account

- **Name** opens the profile dialog, which is where the picture and the name are edited together. A well at the top of the dialog holds the current picture with a camera badge, the format note (PNG, JPG, or WebP, up to 5 MB, cropped to a square), and the **Change photo** and **Remove photo** actions; **Remove photo** appears only once a picture exists. The name field, **Cancel**, and **Save** sit below, and Enter saves. Closing with unsaved edits or a photo still being prepared asks whether to discard them; cancelling that confirmation keeps the draft. Until a picture is set, the app shows your initials in place of one. The picture is stored on this computer only; the name is what mausVoice uses when it writes on your behalf.
- **Change password** sends a password reset link to the signed-in address.
- **Sign out** ends this session on this computer. Your data stays where it is.
- **Danger zone** holds the two destructive rows, **Clear local data** and **Delete account**, each naming its action (**Clear data**, **Delete**). Clearing local data empties fifteen SQLite tables and the app's own stored state on this computer, including the profile picture and the pill's saved position, but it is not a full uninstall or filesystem wipe. Read the confirmation dialog and the [clear-local-data guide](../clear-local-data/) before using it. **Delete account** clears the local profile in this build and does not contact a server. Both confirmations list what the action removes before asking you to type the confirmation word, and their destructive buttons are red rather than the neutral primary fill.

Conditional rows are omitted when their prerequisites are inactive, so if a control described here is absent, confirm the active transcription and styling modes before treating that as an installation fault.

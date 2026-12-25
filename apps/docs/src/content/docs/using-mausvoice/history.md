---
title: "Transcription history"
description: "Review saved raw and processed text, audio snapshots, and history privacy controls."
sidebar:
  order: 6
---

Choose **History** in the left navigation to review persisted transcriptions. Each row shows the recording time at the top left, an inline player when audio was saved, and a compact action pill at the top right with quick **Copy text** and **Retranscribe** buttons (when the row kept its audio) beside the **Options** menu chevron. The transcript sits below the top row, a quiet calendar date sits in the bottom-left corner, and received or sent records carry status chips next to it. The **Options** menu holds the secondary actions: **Export**, **Send to** the active receiver when one is paired, **Transcription details**, and **Delete**. Right-clicking a row opens a context menu with **Copy text**, **Copy ID**, **Transcription details**, **Retranscribe** when the row kept its audio (disabled while a retranscription is in flight), and **Delete**; **Export** and **Send to** live in the **Options** menu.

History exists only when the current privacy settings permit it. **Incognito** prevents transcription history and audio snapshots from being saved. Outside Incognito, mausVoice attempts to save an audio snapshot with each ordinary transcription. History targets 20 rows. Saving a new transcription deletes the oldest row past that target together with its audio snapshot. The same cleanup runs at launch. Protected rows count toward the 20. The cleanup deletes as many unprotected rows as the total exceeds 20 by. History returns to 20 whenever it holds that many rows it may delete. It stays above the target only if the rows it may not delete are themselves 20 or more. The bounded protection cannot reach that. A failed transcription whose audio is waiting for a retry counts toward the target like any other row. The cleanup protects the newest 10 of them ahead of the oldest successful rows. A retry can therefore outlast a newer successful row and still have a recording to send. An eleventh failure waiting for a retry is not protected and waits for eviction like any other row. An audio-write failure can still leave a saved row without playback.

## Inspect, replay, and export

Click a row's card on History or in **Recent transcriptions** on Home, outside its playback and action controls, for the full pipeline record. You can still choose **Transcription details** from the Options menu or from the right-click context menu. Keyboard users can press Tab to reach a row's Transcription details button and then press Enter or Space; closing the dialog returns focus to that button. Depending on what was captured, the dialog separates **Raw transcription**, **After replacements**, and **Final transcription**. It can also show warnings, transcription and post-processing durations, local model/device or API-key labels, operating modes, and the prompts used. A deleted key is reported as unknown rather than exposing an old secret.

A row with saved audio includes the inline player and quick **Retranscribe** button; rows without a saved clip render the same row without playback and without **Retranscribe**, and everything else behaves the same. Playback controls, **Copy text**, **Retranscribe**, **Show more**, the **Options** menu and the context menu keep their own actions without opening **Transcription details**. **Export** lives in the Options menu rather than on the player itself. Focus the playback waveform and use the arrow keys to seek in 5% steps, Home or End to jump to the beginning or end, and Space to play or pause. Retranscription runs the stored clip through the _currently selected_ transcription and post-processing configuration; you choose a language and one of the available styles, and the existing row is updated. It is not a read-only comparison, so export first if the old result matters.

Playback shows a loading indicator while it reads the clip. Activate the same control again to cancel. Starting another clip or leaving the page cancels the previous playback request. Hovering or focusing a clip can prepare its audio without playing it. Recent samples stay in a small memory cache, which deletion and local-data clearing invalidate.

Export opens a file picker and writes a ZIP named from the record ID. It contains `processed.txt`, includes `raw.txt` when raw text is present, and includes the managed clip as `audio.wav`. Treat that archive as sensitive.

## Edit and auto-learn

The **Final transcription** block in the details dialog has an Edit action. Use it to fix a misspelled name or term, then save. mausVoice persists the corrected text. When **Settings → Privacy and data → Auto-learn dictionary** is on, it also adds the corrected words to your glossary terms automatically. A toast names the learned words so you can review or remove them in **Dictionary**. With [Incognito mode](../configuration/incognito-mode/) on, the correction stays in memory and no glossary terms are added; the toast says that instead of naming words.

Auto-learn is conservative. It only adds words that are new in the correction, look like a proper noun, and are not already in your dictionary. A large rewrite adds nothing.

## Learn from corrections in other apps

Turn on **Settings → Privacy and data → Learn from corrections** to watch the target app after a dictation lands. When you fix a mistaken name in place, mausVoice asks on the dictation pill whether to add the corrected spelling to your glossary. Choose **Add** to keep it or **Ignore** to decline; ignored words are not asked about again.

This works on macOS and Windows, where mausVoice can read the focused text field through the accessibility permission. It watches for up to 90 seconds after the final transcript is inserted, and only proposes names, never common words or words already in your dictionary.

## Diagnose with the three text stages

- If the raw text is wrong, investigate microphone quality, dictation language, glossary hints, and the transcription provider or local model.
- If raw text is right but **After replacements** is wrong, inspect replacement dictionary entries and symbol conversion.
- If replacement output is right but final text is wrong, inspect post-processing mode, selected key/model, and style prompt.
- If final text is correct but the target application is empty, investigate insertion and focus rather than reconfiguring speech recognition.

Choosing **Delete** in the Options menu removes the row immediately and offers **Undo** for five seconds. It remains hidden if you leave and return while deletion is pending, and Copy last transcript skips pending deletions. After that window, the database record and its managed audio path are deleted. Keyboard deletion focuses Undo; after undoing or expiry, focus returns to History. There is no confirmation step, so export anything you need first. **Settings → Account → Danger zone → Clear local data** is a broader reset: it attempts to remove managed audio referenced by the deleted rows and sweeps orphaned WAVs in the managed audio directory. Enabling Incognito affects future saves; it does not retroactively erase existing rows.

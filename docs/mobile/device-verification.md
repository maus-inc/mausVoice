# Android device verification

This script closes the hardware gaps that block issue #463. It covers a Redmi 15C and an Android 17 device. Run every step on both devices unless a step names one device.

## Owners

| Area | Owner | Sign-off |
| --- | --- | --- |
| Device run and release approval | Maintainer `@Owie6789` | Required |
| Android build and instrumentation | Android release engineer, assigned before the run | Required |
| Design quality and accessibility | Design lead, assigned before the run | Required |

The maintainer records the device model, Android build, app version code and the evidence paths in the release checklist.

## Prerequisites

Install the debug APK built from the head under review. Use a fresh install for the first scenario.

```bash
export SERIAL="<adb serial>"
export APK="apps/android/app/build/outputs/apk/debug/app-debug.apk"
export EVIDENCE="artifacts/device-verification/$(date +%F)-$SERIAL"

mkdir -p "$EVIDENCE"
adb devices -l
adb -s "$SERIAL" shell getprop ro.product.model
adb -s "$SERIAL" shell getprop ro.build.version.release
adb -s "$SERIAL" shell getprop ro.build.version.sdk
adb -s "$SERIAL" shell getprop ro.build.version.security_patch
adb -s "$SERIAL" shell settings get secure default_input_method
```

Expected: one device in `device` state, the model and Android version recorded, and the current keyboard recorded.

Capture evidence for every scenario.

```bash
adb -s "$SERIAL" exec-out screencap -p > "$EVIDENCE/<step>-<theme>.png"
adb -s "$SERIAL" shell uiautomator dump /sdcard/window.xml
adb -s "$SERIAL" pull /sdcard/window.xml "$EVIDENCE/<step>-<theme>.xml"
adb -s "$SERIAL" shell screenrecord --time-limit 20 /sdcard/<step>.mp4
adb -s "$SERIAL" pull /sdcard/<step>.mp4 "$EVIDENCE/<step>.mp4"
adb -s "$SERIAL" logcat -d -v threadtime > "$EVIDENCE/<step>-logcat.txt"
```

A screenshot proves layout. A screen recording is required for overlay layering, keyboard avoidance, composer transitions, recording states and TalkBack focus order.

## Fresh install and onboarding

```bash
adb -s "$SERIAL" uninstall com.mausvoice.mobile.debug || true
adb -s "$SERIAL" install -r "$APK"
adb -s "$SERIAL" shell pm clear com.mausvoice.mobile.debug
adb -s "$SERIAL" logcat -c
adb -s "$SERIAL" shell am start -W -n com.mausvoice.mobile.debug/com.mausvoice.mobile.ui.MainActivity
```

Manual steps and expected behavior:

1. Step 1 shows "Your keyboard stays yours.", "1 of 3", Continue and Set up later. Tap Continue.
2. Step 2 shows "Two permissions, one purpose each." and the Microphone and Accessibility service rows. Tap Continue.
3. Step 3 shows "Bring your desktop along." and Start using mausVoice. Tap Start using mausVoice.
4. Home shows "Welcome back", the Ready when you are card, the Finish setup card and the Voice, History, Desktop and Settings tabs.

Evidence: one screenshot and one short recording per step, plus the UI dump and logcat. The recording must show the step transition and the home state.

## Microphone permission denial

```bash
adb -s "$SERIAL" shell pm revoke com.mausvoice.mobile.debug android.permission.RECORD_AUDIO
adb -s "$SERIAL" logcat -c
adb -s "$SERIAL" shell am force-stop com.mausvoice.mobile.debug
adb -s "$SERIAL" shell am start -W -n com.mausvoice.mobile.debug/com.mausvoice.mobile.ui.MainActivity
```

Manual steps and expected behavior:

1. Tap Start dictation on Home.
2. Deny the microphone permission in the system dialog.
3. The app shows the toast "Microphone permission is required. Open Permissions to enable it." No recording starts and no notification appears.

Evidence: recording of the denial, screenshot of the toast, logcat filtered for `RECORD_AUDIO` and `permission`, and the Home state after denial. Repeat once with "Don't allow" and once after reopening the app.

## Overlay above Gboard and a second keyboard

Set Gboard as the active keyboard. The exact component depends on the installed package.

```bash
adb -s "$SERIAL" shell ime list -s
adb -s "$SERIAL" shell ime set com.google.android.libraries.inputmethod/.ImeService
adb -s "$SERIAL" shell settings get secure default_input_method
```

If the component differs, use the value printed by `ime list -s`. Repeat with a second keyboard, for example Samsung Keyboard or SwiftKey.

Enable the mausVoice accessibility service.

```bash
adb -s "$SERIAL" shell settings put secure enabled_accessibility_services com.mausvoice.mobile.debug/com.mausvoice.mobile.service.MausVoiceAccessibilityService
adb -s "$SERIAL" shell settings put secure accessibility_enabled 1
```

Manual steps and expected behavior:

1. Open another app with a text field, for example Messages, and focus the field.
2. The keyboard opens. The floating control sits above the keyboard and does not cover the field or the keyboard.
3. Rotate the device while the keyboard is open. The control stays above the keyboard.
4. Switch to the second keyboard. Repeat steps 1 to 3.

Evidence: a 20 second recording per keyboard, screenshots with the keyboard open, and a UI dump. The recording is the proof of layering.

## TalkBack order and labels

```bash
adb -s "$SERIAL" shell cmd package list packages | grep -i talkback
adb -s "$SERIAL" shell settings put secure enabled_accessibility_services com.mausvoice.mobile.debug/com.mausvoice.mobile.service.MausVoiceAccessibilityService:com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService
adb -s "$SERIAL" shell settings put secure accessibility_enabled 1
```

Manual steps and expected behavior:

1. On Home, swipe right through the screen. Focus reaches the top bar, the dictation control, the metrics, Finish setup and the bottom tabs in that order.
2. Every icon-only control announces a purpose. Start dictation and Stop dictation are named. The desktop status pill announces "Desktop link, ...".
3. On Settings, the toggle rows announce their title, state and role.
4. On the Writing styles screen, the radio rows announce the selected state.

Evidence: a recording with TalkBack speech and the UI dump. The recording must include the full Home traversal and the Settings toggle traversal.

## Dynamic type

```bash
adb -s "$SERIAL" shell settings put system font_scale 1.3
adb -s "$SERIAL" shell am force-stop com.mausvoice.mobile.debug
adb -s "$SERIAL" shell am start -W -n com.mausvoice.mobile.debug/com.mausvoice.mobile.ui.MainActivity
```

Repeat at `2.0`. Expected: no clipped titles, no controls pushed off screen, no text under the bottom bar. Check Home, Settings, Writing styles and the Chat composer. Reset with `adb shell settings put system font_scale 1.0`.

Evidence: screenshots at 1.0, 1.3 and 2.0 for each screen. Record any scroll that is needed to reach a control.

## Dark and light mode

```bash
adb -s "$SERIAL" shell cmd uimode night yes
adb -s "$SERIAL" shell am force-stop com.mausvoice.mobile.debug
adb -s "$SERIAL" shell am start -W -n com.mausvoice.mobile.debug/com.mausvoice.mobile.ui.MainActivity
adb -s "$SERIAL" shell cmd uimode night no
```

Expected: the same hierarchy and contrast in both modes. Check the status bar icons, the bottom bar selected state, the recording control, the composer and the permission rows.

Evidence: screenshots of Home, Settings, Writing styles, Chat, History and Permissions in both modes.

## Composer and recording states

1. Start a take. The control enters the recording state and the waveform moves.
2. Speak a sentence. The live transcript appears.
3. Stop the take. The composer shows the transcript with Insert into the field, Copy and Discard.
4. Cancel while recording. The app returns to idle and does not insert text.
5. With Review before insert on, confirm that the transcript waits for approval.

Evidence: a recording of start, live transcript, stop, insert and cancel, plus screenshots of the review card. A still cannot prove the recording pulse or the transition.

## History undo

1. Complete a take.
2. Open History, delete the transcript, then tap Undo in the snackbar.
3. The transcript returns with the same text and timestamp.

Evidence: recording of delete and undo, plus screenshots before and after. Check the retained audio file is restored when Keep audio is on.

## Link pairing and sync

1. On the desktop, open Settings, Link, and show the pairing code.
2. On the phone, open Desktop, scan the code or enter the host and PIN.
3. Confirm the certificate fingerprint matches the desktop.
4. The phone shows Linked and the desktop shows the phone as paired.
5. Change the profile name on the phone. The desktop receives it.
6. Add a dictionary word on the desktop. The phone receives it.
7. Turn off the desktop Link host, change a style on the phone, restart the host, and confirm the queued change flushes.

Evidence: screenshots of both devices at each step, a recording of the pairing, and `adb logcat -d -v threadtime | grep -Ei "link|pair|sync"` from the phone.

## Remote dictation start and cancel

1. On the desktop, start remote dictation for the phone.
2. The phone shows the recording state and the foreground notification.
3. Cancel from the phone. The desktop shows the take as cancelled and inserts no text.
4. Start again and stop normally. The transcript returns to the desktop.

Evidence: recordings of both devices for start, cancel and stop, plus the phone logcat filtered for `dictation`, `Link` and `cancel`.

## Release evidence index

Record each file in the release checklist with the scenario, device, theme, date and result. A scenario without a screenshot and, where motion matters, a recording is not complete.

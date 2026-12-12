# Android visual harness

The Android app has a debug-only preview plane, `PreviewPlaneActivity`. It renders the real Compose screens with deterministic content, without onboarding, a paired desktop, or a live network. The harness drives that plane over `adb` and writes screenshots plus an HTML contact sheet.

This is the Android equivalent of `apps/preview` on port 5193 and `scripts/verify/ui-harness.mjs` for the desktop. The preview plane runs inside the APK, so it exercises the same Compose tree, theme tokens, inset handling and accessibility semantics as the shipped app.

## Commands

```bash
node scripts/android/visual-harness.mjs doctor
node scripts/android/visual-harness.mjs all
```

`all` boots the `mausui` AVD in software mode, builds and installs the debug APK, captures every screen in light and dark, and writes `artifacts/android-visual/index.html`.

Individual stages:

```bash
node scripts/android/visual-harness.mjs boot
node scripts/android/visual-harness.mjs install
node scripts/android/visual-harness.mjs capture --themes light,dark --screens home,settings,link
node scripts/android/visual-harness.mjs report
```

Set `ANDROID_HOME`, `ANDROID_AVD` or `ANDROID_SERIAL` when the defaults do not fit. The default SDK path is `/tmp/android-sdk` and the default AVD is `mausui`.

## What the preview plane covers

- Onboarding, including the permission panel.
- Home, dictation idle state.
- History with seeded transcripts.
- Settings with seeded overlay, provider and privacy values.
- Provider and model.
- Writing styles.
- Dictionary, words and replacements.
- Permissions and the accessibility disclosure.
- Link pairing form.
- Sync groups.
- Chat with seeded turns.
- Diagnostics.
- The preview gallery itself.

Each capture writes a PNG and a UIAutomator XML dump. The XML is the semantics evidence for labels and bounds. The contact sheet allows a reviewer to compare light and dark side by side.

## Requirements

`adb` and the emulator from the Android SDK, a debug build, and one attached device or the `mausui` AVD. The harness runs without hardware acceleration. A full boot takes several minutes on a host without KVM. The capture wait is longer than usual for that reason.

## Limits

The preview plane does not exercise the accessibility overlay over a third-party keyboard, microphone capture, or a real desktop Link session. Those need a physical device and a paired desktop. The harness records that gap in `capture.json` rather than claiming coverage it does not have.

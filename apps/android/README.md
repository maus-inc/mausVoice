# Android

Native Android companion for mausVoice. It keeps the user's keyboard and adds a floating dictation control above the focused field.

## Requirements

- JDK 17.
- Android SDK with compile SDK 35.
- A supported transcription provider and an API key for local dictation. The app lists OpenAI, Groq, Azure Speech, Azure OpenAI, Deepgram, AssemblyAI, ElevenLabs, Gemini, Gladia and a compatible custom endpoint.

## Build

```bash
cd apps/android
./gradlew :app:assembleDebug
```

The debug APK is at `app/build/outputs/apk/debug/app-debug.apk`.

## Test

```bash
cd apps/android
./gradlew :app:testDebugUnitTest
./gradlew :app:lintDebug
./gradlew :app:assembleDebug
./gradlew :app:assembleDebugAndroidTest
./gradlew :app:connectedDebugAndroidTest
```

The JVM tests cover the protocol codec, canonical JSON, HMAC pairing proofs, sync merge rules, command authorization, local remote-control consent, field eligibility, text insertion planning, reconnect backoff, spoken commands and the dictation state machine.

The Compose instrumentation tests cover a fresh-install onboarding run and navigation from Settings to Writing styles. `:app:assembleDebugAndroidTest` proves they compile. `:app:connectedDebugAndroidTest` needs a device or emulator. The device script is `docs/mobile/device-verification.md` and the release gate is `docs/mobile/release-checklist.md`.

## Layout and hierarchy

Screens use `MvScreen` for the page frame, with 28 dp between top-level sections. A section is `MvSection`: a 17 sp title and its card, separated by 8 dp. Use it instead of a bare label so every screen keeps the same rhythm. Interactive controls keep a 48 dp touch target. The preview screenshot tests render every screen in light and dark at 360 dp, plus wide layouts at 800 dp, so layout regressions show up as image changes.

## Visual verification

`scripts/android/visual-harness.mjs` boots the emulator, installs the debug APK and captures the Compose preview screens in both themes. The preview activity is debug-only and renders the real screens with seeded data.

```bash
node scripts/android/visual-harness.mjs setup
node scripts/android/visual-harness.mjs install --serial emulator-5554
node scripts/android/visual-harness.mjs capture --serial emulator-5554 \
  --screens home,history,settings,link,chat,sync,onboarding --themes light,dark \
  --out artifacts/android-redesign
```

The captures land under `artifacts/android-redesign/<theme>/<screen>.png` and are not committed. The onboarding permission and desktop steps are captured with `adb` after advancing the pager.

## Release signing

The release build reads `MAUSVOICE_ANDROID_SIGNING_PROPERTIES`, a Java properties file with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. The release workflow writes this file from Actions secrets. Never commit the keystore or the properties file. Without signing properties the build produces `app-release-unsigned.apk`; the workflow keeps that file out of the public release.

Version metadata comes from `-PmausvoiceVersionName` and `-PmausvoiceVersionCode`. The release workflow passes the dispatcher version and the workflow run number.

## What is not in this build

- On-device transcription models.
- Arbitrary desktop tool execution over Link. Settings, history, styles, agent settings, chat and usage sync through capability-scoped groups, and tool approvals stay on the desktop.
- A physical-device proof of keyboard layering, instrumentation tests and a signed public release.

See `docs/mobile/feature-parity.md` for the full matrix.

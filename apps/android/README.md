# Android

Native Android companion for mausVoice. It keeps the user's keyboard and adds a floating dictation control above the focused field.

## Requirements

- JDK 17.
- Android SDK with compile SDK 35.
- An OpenAI-compatible transcription endpoint and an API key for local dictation.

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
```

The JVM tests cover the protocol codec, canonical JSON, HMAC pairing proofs, sync merge rules, command authorization, local remote-control consent, field eligibility, text insertion planning, reconnect backoff, spoken commands and the dictation state machine.

Instrumentation and real-device tests are not run in this environment. They remain a named release limitation.

## Release signing

The release build reads `MAUSVOICE_ANDROID_SIGNING_PROPERTIES`, a Java properties file with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`. The release workflow writes this file from Actions secrets. Never commit the keystore or the properties file. Without signing properties the build produces `app-release-unsigned.apk`; the workflow keeps that file out of the public release.

Version metadata comes from `-PmausvoiceVersionName` and `-PmausvoiceVersionCode`. The release workflow passes the dispatcher version and the workflow run number.

## What is not in this build

- The desktop Link v2 host.
- End-to-end phone-to-desktop delivery and remote desktop dictation.
- On-device transcription models.
- Streaming interim transcripts.

See `docs/mobile/feature-parity.md` for the full matrix.

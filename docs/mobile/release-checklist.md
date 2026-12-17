# Android release checklist

Use this checklist before a public Android release. Issue #463 stays open until every unverified row has evidence attached.

## Owners

| Area | Owner | Approval |
| --- | --- | --- |
| Device and release run | Maintainer `@Owie6789` | Required |
| Android build and signing | Android release engineer, assigned before the run | Required |
| Design and accessibility sign-off | Design lead, assigned before the run | Required |

## Status

| Item | Status | Evidence |
| --- | --- | --- |
| Unit tests and lint | Verified on the review working tree | 138 tests, 0 failures, 0 skipped, 25 XML suites; `lintDebug` BUILD SUCCESSFUL |
| Debug APK | Verified on the review working tree | `app-debug.apk`, 20,786,168 bytes, SHA-256 `5e362f13a04a85c830d09422a3411aa35881cc98367b52757bdfdb78763c9b08`, version `0.1.0-debug`, version code 1, target SDK 35, no input method component |
| Unsigned release build | Verified locally before the signed build | `app-release-unsigned.apk`, 14,092,014 bytes, SHA-256 `d7ef22a73ac8883f41839979bea7e26beb13e7b68b4bf55e2ba48b576b6cf60b`, package `com.mausvoice.mobile`, target SDK 35, no input method component |
| Test-signed release build | Verified locally with a throwaway test keystore | `app-release.apk`, one signer, certificate `CN=mausVoice Test`, SHA-256 `127dd3d094c73428f6e20f2edfe2d75e7d93a18bf62a2dc2ef59401bb53022f6`. This proves the Gradle signing path, not the production key |
| Instrumentation tests | Compiled, not run | `:app:assembleDebugAndroidTest` BUILD SUCCESSFUL. `:app:connectedDebugAndroidTest` failed with `No connected devices!` because this sandbox has no `/dev/kvm` and no emulator image |
| Physical Redmi 15C | Not run | Use `docs/mobile/device-verification.md` |
| Android 17 device | Not run | Use `docs/mobile/device-verification.md` |
| Overlay above Gboard | Not run | Use `docs/mobile/device-verification.md` |
| Second keyboard overlay | Not run | Use `docs/mobile/device-verification.md` |
| Real microphone and permission denial | Not run | Use `docs/mobile/device-verification.md` |
| TalkBack order and labels | Not run | Use `docs/mobile/device-verification.md` |
| Dynamic type | Not run | Use `docs/mobile/device-verification.md` |
| LAN Link pairing and sync | Not run | Use `docs/mobile/device-verification.md` |
| Remote dictation start and cancel | Not run | Use `docs/mobile/device-verification.md` |
| Production signature | Blocked | The four signing secrets are absent |
| Public release | Blocked | Needs the device evidence and the production signature |

## Signing secrets

The public release needs four repository secrets.

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64 of the release keystore |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Key alias |
| `ANDROID_KEY_PASSWORD` | Key password |

Create the keystore once and back it up before the first public release. Losing it means existing installs cannot update in place.

```bash
keytool -genkeypair -v \
  -keystore mausvoice-release.jks \
  -alias mausvoice \
  -keyalg RSA \
  -keysize 4096 \
  -validity 10000

base64 -w0 mausvoice-release.jks > mausvoice-release.jks.b64
```

On macOS use `base64 -i mausvoice-release.jks -o mausvoice-release.jks.b64`.

Set the secrets with the GitHub CLI.

```bash
gh secret set ANDROID_KEYSTORE_BASE64 --repo maus-inc/mausVoice < mausvoice-release.jks.b64
gh secret set ANDROID_KEYSTORE_PASSWORD --repo maus-inc/mausVoice
gh secret set ANDROID_KEY_ALIAS --repo maus-inc/mausVoice
gh secret set ANDROID_KEY_PASSWORD --repo maus-inc/mausVoice
```

Delete the local keystore, the Base64 file and the shell history entries after the secrets are stored. Never commit a keystore or a properties file.

## Signing gate

The pull request workflow `.github/workflows/build-android.yml` builds the debug APK and does not read signing secrets. The repository security policy forbids a pull request workflow from reading secrets, and a fork pull request has none. The release workflow `.github/workflows/release.yml` is the signing path.

`scripts/ci/validate-android-signing.mjs` decides the signing mode.

- No secrets: the release job builds an unsigned engineering APK and removes it from the public release.
- All four secrets: the release job builds and verifies a signed APK.
- Some secrets: the release job fails with `::error::Android signing is partially configured. Missing <names>. Set all four signing secrets or none.`

Verify the gate locally.

```bash
node scripts/ci/validate-android-signing.mjs
ANDROID_KEYSTORE_BASE64=fixture node scripts/ci/validate-android-signing.mjs
```

The first command prints `unsigned`. The second exits 1 and names the three missing secrets. `node --test scripts/ci/validate-android-signing.test.mjs` covers the four resolver cases and the release workflow wiring.

## Signed APK verification

After the release workflow produces `mausVoice-<version>-android.apk`, verify it before publishing.

```bash
APKSIGNER="$(find "$ANDROID_HOME/build-tools" -name apksigner -type f | sort -V | tail -1)"
"$APKSIGNER" verify --print-certs mausVoice-<version>-android.apk
sha256sum mausVoice-<version>-android.apk
cat mausVoice-<version>-android.apk.sha256
aapt2 dump badging mausVoice-<version>-android.apk | head -5
```

Expected: `apksigner` reports the release certificate, the SHA-256 line matches the checksum file, and the package is `com.mausvoice.mobile` with the expected version code and target SDK 35. The APK must not declare an input method service.

## Device evidence

Run `docs/mobile/device-verification.md` on both devices. Attach one evidence folder per device. Each folder needs screenshots, UI dumps, logcat and recordings for every motion or layering scenario.

The release is not ready while any row in the status table is `Not run` or `Blocked`.

## Final commands

```bash
cd apps/android
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
./gradlew :app:assembleDebugAndroidTest
./gradlew :app:connectedDebugAndroidTest
```

The first command must pass. The second must pass. The third must run on a device or emulator and report the test count. A missing device is not a pass.

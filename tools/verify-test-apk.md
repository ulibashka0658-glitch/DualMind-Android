# Verify a DualMind test APK without installing it

1. Open a successful **DualMind Android APK** GitHub Actions run on
   `maid-base`. Confirm that its commit matches the code under test.
2. Download `maid-base-test-apks` for that run. Compare the ZIP SHA-256
   with the artifact digest from GitHub Actions. A digest from an
   unrelated or failed run is not a trusted baseline.
3. Extract the APK for your target ABI into a separate directory.
   The Samsung ARM64 package is `app-arm64-v8a-release.apk`.
4. Verify the APK with Android SDK Build Tools:

   ```sh
   sha256sum maid-base-test-apks.zip
   apksigner verify --verbose --print-certs app-arm64-v8a-release.apk
   aapt dump badging app-arm64-v8a-release.apk | grep -E '^package:|^native-code:'
   ```

5. Check the package ID, ABI and version code. The current test package
   ID is `com.danemadsen.maid`. Compare the signer certificate's SHA-256
   with an independently trusted previous build for the same package.
   A valid signature alone does not establish that the package is from
   the same signer. A match with a previous CI artifact also does not
   prove compatibility with the app currently installed on a device.

These checks do not install the package, read app data, or validate the
app's behavior. Do not remove existing app data to get around a signing
or package mismatch.

## Isolated Android QA build

Run **DualMind Android APK** on `maid-base` with `android_qa` enabled, or use the
`[android-qa]` marker on an intentional QA push. Download the
`maid-base-android-qa` artifact. Check that the selected APK has package
`com.danemadsen.maid.qa` and passes signature verification before installation.
It has its own app storage and launch icon; do not install it as an update to
`com.danemadsen.maid`. Use only test chats and test credentials in this copy.

For the transport check, run
`python -B tools/local-dialogue/expo_loopback_probe.py` in Termux on the same
device, then tap **Test local HTTP cancellation** in the QA app's Diagnostics.
Match that result's session to the fixture output: both phases must record
`peer-closed`. A reported JS timeout or cancellation alone does not establish
that Android closed the connection. The fixture listens only on loopback and
exits after two requests or 120 seconds. This checks the Expo HTTP adapter,
not the full chat UI or a real account connection.

### Dev/QA-only model request cancellation

In Termux, run `python -B tools/local-dialogue/provider_loopback_probe.py` from the repository. In the separate QA app, open diagnostics and choose **Тест отмены запроса модели**. This sends only synthetic data to `127.0.0.1:18766`; it does not select a model, change an account, or persist a chat. Compare the displayed session ID to the fixture's `peer-closed` line for each of `before-headers` and `after-chunk`. The client result alone does not establish that the Android connection closed.

### QA-only browser return (no sign-in)

Run `python -B tools/local-dialogue/browser_return_probe.py` in Termux. In the separate QA app, choose **Тест возврата из браузера** in diagnostics, then press **Вернуться в DualMind QA** on the local page. Require the QA app to display `verified-return` with the same session ID as the fixture's `fixture-page-served`. Repeat once by closing the browser instead, expecting `not-returned`. This checks the Android browser/custom-scheme handoff only, not ChatGPT sign-in, token exchange, or its loopback callback.

### Isolated Android emulator smoke test in CI

An explicitly marked push (`[android-qa] [android-native-smoke]`) on public
`maid-base` adds a bounded native test to the existing GitHub-hosted QA build.
It requires an already accessible KVM device; it never elevates privileges or
connects to a phone. It installs the signed x86_64 QA APK in a fresh emulator,
opens QA settings and uses ADB reverse to a synthetic HTTP fixture on the
runner. A pass requires both server-observed socket closures and the same
session ID in the app's result. The ordinary APK job does not run this test.
The QA artifact is uploaded first, so an unavailable emulator is distinguishable
from a failed build. This covers native Android provider cancellation, not
Samsung-specific behavior, browser return, sign-in or a real model API.

For the existing authorized Termux phone connection, the same provider runner
can check eligibility without touching the screen:
`python -B tools/android_qa_emulator_smoke.py --phone-preflight 1681`
(use the exact verified QA version installed on the device). It requires owner
profile 0, the existing authorized transport and matching boot ID, an awake
screen already focused on QA, and at least ten minutes without interaction.
It never wakes, unlocks, opens an app or changes settings. If eligible and
the QA settings view is already open with Diagnostics collapsed, replace
`--phone-preflight` with `--phone-run` to check both socket closures and the
matching result. It stops before UI input if QA loses focus. Do not start a
second port 18766 server before this mode; the runner starts and cleans up
its own local fixture.

## Field acceptance and ChatGPT sign-in

See the [Android field-check plan](chatgpt-plan-field-check.md).

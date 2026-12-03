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

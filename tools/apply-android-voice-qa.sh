#!/usr/bin/env bash
set -euo pipefail

[[ "${DUALMIND_ANDROID_QA:-0}" == 1 ]] || exit 0
root="$(pwd -P)"
patch="$root/patches/android-voice-qa-v1.patch"
rel="node_modules/expo-speech-recognition"
package="$root/$rel"
[[ -f "$patch" && -d "$package" && ! -L "$package" ]]
node -e 'if (require(process.argv[1]).version !== "57.0.0") process.exit(1)' "$package/package.json"
git -C "$root" apply --check --directory="$rel" "$patch"
git -C "$root" apply --directory="$rel" "$patch"
git -C "$root" apply --reverse --check --directory="$rel" "$patch"

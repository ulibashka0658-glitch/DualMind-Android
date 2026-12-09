#!/usr/bin/env bash
set -euo pipefail

[[ "${DUALMIND_ANDROID_QA:-0}" == 1 ]] || { echo "Android QA build required." >&2; exit 1; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source="$root/tools/local-dialogue/android-loopback-qa"
target="$root/modules/dualmind-loopback-qa"

[[ ! -e "$target" ]] || { echo "Refusing to overwrite an existing Expo module." >&2; exit 1; }
mkdir -p "$root/modules"
cp -R "$source/expo-module" "$target"
for file in LoopbackBrowserQa.java LoopbackCallbackRequest.java LoopbackCallbackListener.java LoopbackCallbackQaCheck.java LoopbackCallbackLease.java; do
  {
    printf 'package org.dualmind.loopbackqa;\n\n'
    cat "$source/$file"
  } > "$target/android/src/main/java/org/dualmind/loopbackqa/$file"
done

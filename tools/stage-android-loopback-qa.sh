#!/usr/bin/env bash
set -euo pipefail

[[ "${DUALMIND_ANDROID_QA:-0}" == 1 ]] || { echo "Android QA build required." >&2; exit 1; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source="$root/tools/local-dialogue/android-loopback-qa"
target="$root/modules/dualmind-loopback-qa"

[[ ! -e "$target" ]] || { echo "Refusing to overwrite an existing Expo module." >&2; exit 1; }
mkdir -p "$root/modules"
cp -R "$source/expo-module" "$target"
for file in LoopbackBrowserQa.java LoopbackCallbackRequest.java LoopbackCallbackListener.java LoopbackCallbackQaCheck.java LoopbackCallbackLease.java ChatGptPlanRsaVerifier.java; do
  {
    printf 'package org.dualmind.loopbackqa;\n\n'
    cat "$source/$file"
  } > "$target/android/src/main/java/org/dualmind/loopbackqa/$file"
done

cat > "$root/context/language-model/chatgpt-plan-text-qa-entry.ts" <<'QA_TEXT_ENTRY'
import { checkExpoLocalTextTurn } from "../../tools/local-dialogue/expo-chatgpt-plan-text-qa";

export type LocalTextQaRunner = (signal: AbortSignal) => Promise<void>;

export function getLocalTextQaRunner(): LocalTextQaRunner {
  return checkExpoLocalTextTurn;
}
QA_TEXT_ENTRY

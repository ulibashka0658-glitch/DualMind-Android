#!/usr/bin/env bash
set -euo pipefail

[[ "${DUALMIND_ANDROID_QA:-0}" == 1 ]] || { echo "Android QA build required." >&2; exit 1; }
if [[ "${DUALMIND_ANDROID_FIELD_QA:-0}" == 1 ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted &&
    "${RUNNER_OS:-}" == Linux && "${GITHUB_REPOSITORY:-}" == ulibashka0658-glitch/DualMind-Android &&
    "${GITHUB_REF:-}" == refs/heads/maid-base && "${GITHUB_EVENT_NAME:-}" == push &&
    "${DUALMIND_CI_EXPO_TRANSPORT:-0}" == 0 && "${DUALMIND_CI_EXPO_BUTTON:-0}" == 0 &&
    "${DUALMIND_CI_EXPO_CONTINUITY:-0}" == 0 && "${DUALMIND_CI_ANDROID_RSA:-0}" == 0 &&
    "${DUALMIND_CI_ANDROID_RSA_EXPO:-0}" == 0 ]] || exit 2
fi
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source="$root/tools/local-dialogue/android-loopback-qa"
target="$root/modules/dualmind-loopback-qa"

if [[ "${DUALMIND_CI_ANDROID_RSA_EXPO:-0}" == 1 ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted &&
    "${RUNNER_OS:-}" == Linux && "${GITHUB_REPOSITORY:-}" == ulibashka0658-glitch/DualMind-Android &&
    "${GITHUB_REF:-}" == refs/heads/maid-base && "${GITHUB_EVENT_NAME:-}" == push &&
    "${DUALMIND_CI_EXPO_TRANSPORT:-}" == 1 && "${DUALMIND_CI_EXPO_CONTINUITY:-}" == 1 &&
    "${DUALMIND_CI_EXPO_BUTTON:-0}" == 0 && "${DUALMIND_CI_ANDROID_RSA:-0}" == 0 ]] || exit 2
fi

[[ ! -e "$target" ]] || { echo "Refusing to overwrite an existing Expo module." >&2; exit 1; }
mkdir -p "$root/modules"
cp -R "$source/expo-module" "$target"
for file in LoopbackBrowserQa.java LoopbackCallbackRequest.java LoopbackCallbackListener.java LoopbackCallbackQaCheck.java LoopbackCallbackLease.java ChatGptPlanRsaVerifier.java; do
  {
    printf 'package org.dualmind.loopbackqa;\n\n'
    cat "$source/$file"
  } > "$target/android/src/main/java/org/dualmind/loopbackqa/$file"
done

if [[ "${DUALMIND_CI_ANDROID_RSA_EXPO:-0}" == 1 ]]; then
  qa_java="$target/android/src/main/java/org/dualmind/loopbackqa"
  {
    printf 'package org.dualmind.loopbackqa;\n\n'
    cat "$source/LoopbackTabVisibility.java"
  } > "$qa_java/LoopbackTabVisibility.java"
  cp "$source/android-compile/LoopbackAndroidTabVisibility.java" "$qa_java/"
  # Match the version pinned by expo-web-browser@57.0.2. Only this fixture needs
  # access to AndroidX types at compile time in the separate QA module.
  printf '\ndependencies { implementation "androidx.browser:browser:1.6.0" }\n' \
    >> "$target/android/build.gradle"
fi

if [[ "${DUALMIND_CI_ANDROID_RSA:-0}" == 1 ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted &&
    "${RUNNER_OS:-}" == Linux && "${GITHUB_REPOSITORY:-}" == ulibashka0658-glitch/DualMind-Android &&
    "${GITHUB_REF:-}" == refs/heads/maid-base && "${GITHUB_EVENT_NAME:-}" == push &&
    "${DUALMIND_CI_EXPO_TRANSPORT:-}" == 1 && "${DUALMIND_CI_EXPO_CONTINUITY:-}" == 1 ]] || exit 2
  {
    printf 'package org.dualmind.loopbackqa;\n\n'
    cat "$source/ChatGptPlanRsaVerifierSmoke.java"
  } > "$target/android/src/main/java/org/dualmind/loopbackqa/ChatGptPlanRsaVerifierSmoke.java"
  printf '%s\n' '-keep class org.dualmind.loopbackqa.ChatGptPlanRsaVerifierSmoke { public static void main(java.lang.String[]); }' \
    >> "$target/android/consumer-rules.pro"
fi

cat > "$root/context/language-model/chatgpt-plan-text-qa-entry.ts" <<'QA_TEXT_ENTRY'
import { checkExpoLocalTextTurn } from "../../tools/local-dialogue/expo-chatgpt-plan-text-qa";

export type LocalTextQaRunner = (signal: AbortSignal) => Promise<void>;

export function getLocalTextQaRunner(): LocalTextQaRunner {
  return checkExpoLocalTextTurn;
}
QA_TEXT_ENTRY

if [[ "${DUALMIND_ANDROID_FIELD_QA:-0}" == 1 ]]; then
  cat > "$root/context/language-model/chatgpt-plan-field-qa-entry.ts" <<'FIELD_QA_ENTRY'
import { checkExpoFieldRsaCatalog } from "../../tools/local-dialogue/expo-field-rsa-catalog-qa";
import type { LocalTextQaRunner } from "./chatgpt-plan-text-qa-entry";

export function getFieldQaRunner(): LocalTextQaRunner {
  return checkExpoFieldRsaCatalog;
}
FIELD_QA_ENTRY
fi

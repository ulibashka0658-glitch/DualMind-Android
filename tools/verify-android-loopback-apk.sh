#!/usr/bin/env bash
set -euo pipefail

[[ $# == 4 && ( "$3" == 0 || "$3" == 1 ) && ( "$4" == 0 || ( "$4" == 1 && "$3" == 1 ) ) ]] || {
  echo "Usage: $0 DEXDUMP APK QA_0_OR_1 NATIVE_ART_0_OR_1" >&2
  exit 2
}

# Read defined classes across all DEX files, not class references or JS strings.
"$1" "$2" | LC_ALL=C awk -v qa="$3" -v art="$4" '
  BEGIN { quote = sprintf("%c", 39); prefix = quote "Lorg/dualmind/loopbackqa/" }
  $1 == "Class" && $2 == "descriptor" && $3 == ":" && NF == 4 && $4 ~ /^.L[^[:space:]]+;.$/ {
    seen++
    if ($4 == quote "Lcom/danemadsen/maid/download/GgufImportGuardSmoke;" quote) ggufSmoke++
    if (index($4, prefix) != 1) next
    count++
    if ($4 == prefix "LoopbackBrowserQaModule;" quote) module++
    if ($4 == prefix "LoopbackBrowserQa;" quote) server++
    if ($4 == prefix "LoopbackVisibleBrowser;" quote) visible++
    if ($4 == prefix "LoopbackAndroidTabVisibility;" quote) tabCallback++
    if ($4 == prefix "LoopbackCallbackQaCheck;" quote) callback++
    if ($4 == prefix "LoopbackCallbackListener;" quote) listener++
    if ($4 == prefix "LoopbackCallbackRequest;" quote) parser++
    if ($4 == prefix "LoopbackCallbackLease;" quote) lease++
    if ($4 == prefix "LoopbackCallbackLease$Handle;" quote) handle++
    if ($4 == prefix "ChatGptPlanRsaVerifier;" quote) rsa++
  }
  END {
    if (!seen || (qa == 1 ? module != 1 || server != 1 || visible != 1 || tabCallback != 1 || callback != 1 || listener != 1 || parser != 1 || lease != 1 || handle != 1 || rsa != 1 : count != 0)) {
      printf "Loopback DEX mismatch: QA=%d, definitions=%d, QA classes=%d, module=%d, server=%d, callback=%d, listener=%d, parser=%d, lease=%d, handle=%d, rsa=%d\n", qa, seen, count, module, server, callback, listener, parser, lease, handle, rsa > "/dev/stderr"
      exit 1
    }
    if (ggufSmoke + 0 != art) {
      printf "GGUF smoke DEX mismatch: expected=%d, found=%d\n", art, ggufSmoke > "/dev/stderr"
      exit 1
    }
    printf "GGUF smoke DEX verified: native ART=%d\n", art
    printf "Loopback DEX verified: QA=%d, QA classes=%d\n", qa, count
  }
'

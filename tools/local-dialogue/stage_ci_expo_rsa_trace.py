"""Install a React Native bootstrap observer in the generated RSA QA app only."""
import os
from pathlib import Path
import sys

from stage_ci_expo_transport import EXPECTED

SOURCE = Path("android/app/src/main/java/com/danemadsen/maid/qa/MainApplication.kt")
START = "  override fun onCreate() {\n    super.onCreate()\n"
TAG = "DualMindQaRn"
OBSERVER = """    com.facebook.react.bridge.ReactMarker.addListener { marker, _, _ ->
      val phase = when (marker) {
        com.facebook.react.bridge.ReactMarkerConstants.RUN_JS_BUNDLE_START -> "bundle-start"
        com.facebook.react.bridge.ReactMarkerConstants.RUN_JS_BUNDLE_END -> "bundle-end"
        else -> null
      }
      if (phase != null) android.util.Log.i("DualMindQaRn", phase)
    }
    android.util.Log.i("DualMindQaRn", "listener-installed")
"""


def stage(root, environment):
    required = {**EXPECTED, "DUALMIND_CI_ANDROID_RSA_EXPO": "1", "DUALMIND_CI_EXPO_CONTINUITY": "1"}
    if (any(environment.get(key) != expected for key, expected in required.items())
            or environment.get("DUALMIND_CI_ANDROID_RSA", "0") != "0"
            or environment.get("DUALMIND_CI_EXPO_BUTTON", "0") != "0"):
        raise ValueError("React Native observer requires the isolated RSA Expo QA build")
    target = root / SOURCE
    if target.resolve() != root.resolve() / SOURCE:
        raise ValueError("Refusing to edit a relocated Android application source")
    source = target.read_text(encoding="utf-8")
    if (not source.startswith("package com.danemadsen.maid.qa\n") or source.count(START) != 1
            or source.count("loadReactNative(this)") != 1
            or source.index("loadReactNative(this)") < source.index(START) or TAG in source):
        raise ValueError("Unrecognized generated QA Application; no observer installed")
    target.write_text(source.replace(START, START + OBSERVER), encoding="utf-8")


if __name__ == "__main__":
    try:
        stage(Path(__file__).resolve().parents[2], os.environ)
    except (OSError, ValueError) as error:
        sys.exit(str(error))
    print("Native React startup observer staged only in the isolated RSA Expo build")

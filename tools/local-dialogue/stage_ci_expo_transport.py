"""Stage the alternate, credential-free Expo entry only in an isolated CI build."""
import json
import os
from pathlib import Path
import shutil
import sys

SOURCE = Path("tools/local-dialogue/android-ci-expo-entry.tsx.in")
BUTTON_SOURCE = Path("tools/local-dialogue/android-ci-expo-button-entry.tsx.in")
BUTTON_FLAG = "DUALMIND_CI_EXPO_BUTTON"
CONTINUITY_FLAG = "DUALMIND_CI_EXPO_CONTINUITY"
CONTINUITY_SOURCE = Path("tools/local-dialogue/android-ci-expo-continuity-entry.tsx.in")
RSA_EXPO_FLAG = "DUALMIND_CI_ANDROID_RSA_EXPO"
RSA_EXPO_SOURCE = Path("tools/local-dialogue/android-ci-expo-rsa-entry.tsx.in")
ENTRY = Path("dualmind-ci-expo-entry.tsx")
EXPECTED = {
    "GITHUB_ACTIONS": "true",
    "GITHUB_EVENT_NAME": "push",
    "RUNNER_ENVIRONMENT": "github-hosted",
    "RUNNER_OS": "Linux",
    "GITHUB_REPOSITORY": "ulibashka0658-glitch/DualMind-Android",
    "GITHUB_REF": "refs/heads/maid-base",
    "DUALMIND_ANDROID_QA": "1",
    "DUALMIND_CI_EXPO_TRANSPORT": "1",
}


def stage(root, environment):
    if any(environment.get(key) != expected for key, expected in EXPECTED.items()):
        raise ValueError("Expo transport entry requires the isolated Android QA transport job")
    button = environment.get(BUTTON_FLAG, "0")
    if button not in {"0", "1"}:
        raise ValueError("Invalid isolated Expo button mode")
    continuity = environment.get(CONTINUITY_FLAG, "0")
    if continuity not in {"0", "1"} or button == continuity == "1":
        raise ValueError("Invalid isolated Expo continuity mode")
    rsa_expo = environment.get(RSA_EXPO_FLAG, "0")
    if rsa_expo not in {"0", "1"} or (rsa_expo == "1" and (continuity != "1" or environment.get("DUALMIND_CI_ANDROID_RSA") == "1")):
        raise ValueError("Invalid isolated Expo RSA mode")
    source_path = (RSA_EXPO_SOURCE if rsa_expo == "1" else CONTINUITY_SOURCE if continuity == "1"
                   else BUTTON_SOURCE if button == "1" else SOURCE)
    package = root / "package.json"
    manifest = json.loads(package.read_text(encoding="utf-8"))
    if manifest.get("main") != "expo-router/entry" or (root / ENTRY).exists():
        raise ValueError("Refusing to overwrite an existing or alternate entry")
    with (root / source_path).open("rb") as source, (root / ENTRY).open("xb") as target:
        shutil.copyfileobj(source, target)
    manifest["main"] = str(ENTRY)
    package.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    try:
        stage(Path(__file__).resolve().parents[2], os.environ)
    except (OSError, ValueError) as error:
        sys.exit(str(error))
    print("Isolated Expo transport entry staged; do not distribute this APK")

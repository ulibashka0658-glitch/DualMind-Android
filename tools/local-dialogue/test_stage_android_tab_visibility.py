"""Stage native tab visibility only in an authorized Android QA build."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
PROFILE = {
    "GITHUB_ACTIONS": "true",
    "RUNNER_ENVIRONMENT": "github-hosted",
    "RUNNER_OS": "Linux",
    "GITHUB_REPOSITORY": "ulibashka0658-glitch/DualMind-Android",
    "GITHUB_REF": "refs/heads/maid-base",
    "GITHUB_EVENT_NAME": "push",
    "DUALMIND_ANDROID_QA": "1",
    "DUALMIND_CI_ANDROID_RSA_EXPO": "1",
    "DUALMIND_CI_EXPO_TRANSPORT": "1",
    "DUALMIND_CI_EXPO_CONTINUITY": "1",
}


class StageAndroidTabVisibilityTest(unittest.TestCase):
    def stage(self, **overrides):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "context/language-model").mkdir(parents=True)
            (root / "tools/local-dialogue").mkdir(parents=True)
            shutil.copy(
                ROOT / "tools/stage-android-loopback-qa.sh",
                root / "tools/stage-android-loopback-qa.sh",
            )
            shutil.copytree(
                ROOT / "tools/local-dialogue/android-loopback-qa",
                root / "tools/local-dialogue/android-loopback-qa",
            )
            env = {"PATH": os.environ["PATH"], **PROFILE, **overrides}
            result = subprocess.run(
                ["bash", str(root / "tools/stage-android-loopback-qa.sh")],
                env=env, capture_output=True, timeout=5, check=False,
            )
            module = root / "modules/dualmind-loopback-qa"
            if not module.exists():
                return result.returncode, set(), None
            java = {path.name for path in module.rglob("*") if path.suffix in {".java", ".kt"}}
            gradle = (module / "android/build.gradle").read_text()
            return result.returncode, java, gradle

    def test_isolated_profile_stages_both_classes_and_matching_dependency(self):
        code, java, gradle = self.stage()
        self.assertEqual(code, 0)
        self.assertTrue({"LoopbackTabVisibility.java", "LoopbackAndroidTabVisibility.java", "LoopbackVisibleBrowser.kt"} <= java)
        self.assertIn('implementation "androidx.browser:browser:1.6.0"', gradle)

    def test_standard_qa_stages_controller_and_dependency(self):
        code, sources, gradle = self.stage(DUALMIND_CI_ANDROID_RSA_EXPO="0")
        self.assertEqual(code, 0)
        self.assertTrue({"LoopbackTabVisibility.java", "LoopbackAndroidTabVisibility.java",
                         "LoopbackVisibleBrowser.kt"} <= sources)
        self.assertIn('implementation "androidx.browser:browser:1.6.0"', gradle)

    def test_ordinary_build_cannot_stage_any_module(self):
        code, sources, gradle = self.stage(DUALMIND_ANDROID_QA="0", DUALMIND_CI_ANDROID_RSA_EXPO="0")
        self.assertNotEqual(code, 0)
        self.assertFalse(sources)
        self.assertIsNone(gradle)

    def test_forbidden_profiles_do_not_create_module(self):
        for variables in (
            {"RUNNER_ENVIRONMENT": "self-hosted"},
            {"GITHUB_REF": "refs/heads/other"},
            {"GITHUB_REPOSITORY": "fork/repo"},
            {"GITHUB_EVENT_NAME": "workflow_dispatch"},
            {"DUALMIND_ANDROID_QA": "0"},
            {"DUALMIND_CI_EXPO_CONTINUITY": "0"},
            {"DUALMIND_ANDROID_FIELD_QA": "1"},
            {"DUALMIND_CI_EXPO_BUTTON": "1"},
        ):
            with self.subTest(variables=variables):
                code, java, gradle = self.stage(**variables)
                self.assertNotEqual(code, 0)
                self.assertFalse(java)
                self.assertIsNone(gradle)

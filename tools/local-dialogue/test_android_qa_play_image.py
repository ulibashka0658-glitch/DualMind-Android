"""Exercise the hosted QA profile guard without ADB, downloads, or an emulator."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "android-qa-emulator.sh"
PLAY = "system-images;android-35;google_apis_playstore;x86_64"
BASE = {
    "GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_OS": "Linux",
    "GITHUB_REPOSITORY": "ulibashka0658-glitch/DualMind-Android", "GITHUB_REF": "refs/heads/maid-base",
    "GITHUB_EVENT_NAME": "push", "DUALMIND_ANDROID_QA": "1", "DUALMIND_CI_EXPO_TRANSPORT": "1",
    "DUALMIND_CI_EXPO_CONTINUITY": "1", "DUALMIND_CI_ANDROID_RSA_EXPO": "1",
}


class AndroidQaPlayImageTest(unittest.TestCase):
    def run_guard(self, overrides):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            apk = folder / "app-x86_64-release.apk"
            apk.touch()
            commands = {
                "adb": 'printf "List of devices attached\\n"; [ "${OTHER_DEVICE:-0}" = 0 ] || printf "guard-fixture\\tdevice\\n"',
                "sdkmanager": 'printf "SDK mock: %s\\n" "$2"; [ "${BOOT_FIXTURE:-0}" = 1 ] || exit 87',
                "avdmanager": ('[ "${BOOT_FIXTURE:-0}" = 1 ] || exit 86; '
                               'path="$ANDROID_AVD_HOME/dualmind-ci-smoke.avd"; mkdir -p "$path"; '
                               'printf "hw.lcd.width=1080\\nhw.lcd.height=2400\\nhw.lcd.density=420\\n" >"$path/config.ini"'),
                "emulator/emulator": 'cat "$ANDROID_AVD_HOME/dualmind-ci-smoke.avd/config.ini"; exit 88',
            }
            for name, body in commands.items():
                path = folder / name
                path.parent.mkdir(exist_ok=True)
                path.write_text("#!/bin/sh\n" + body + "\n", encoding="ascii")
                path.chmod(0o700)
            env = {"PATH": f"{work}:{os.defpath}", "ANDROID_HOME": work, **BASE, **overrides}
            return subprocess.run(["bash", str(SCRIPT), str(apk), "--text-transport"],
                                  env=env, text=True, capture_output=True, timeout=9)

    def test_only_opt_in_uses_play_sdk(self):
        opt_in = self.run_guard({"DUALMIND_CI_ANDROID_PLAY_IMAGE": "1"})
        self.assertEqual(opt_in.returncode, 87)
        self.assertIn(f"SDK mock: {PLAY}", opt_in.stdout)
        normal = self.run_guard({})
        self.assertEqual(normal.returncode, 87)
        self.assertNotIn(PLAY, normal.stdout)

    def test_rejects_non_rsa_field_or_untrusted_runner_before_sdk(self):
        for bad in ({"DUALMIND_CI_ANDROID_RSA_EXPO": "0"}, {"DUALMIND_ANDROID_FIELD_QA": "1"},
                    {"GITHUB_REF": "refs/heads/main"}, {"RUNNER_ENVIRONMENT": "self-hosted"},
                    {"GITHUB_EVENT_NAME": "workflow_dispatch"}, {"DUALMIND_CI_ANDROID_PLAY_IMAGE": "unknown"}):
            with self.subTest(bad=bad):
                result = self.run_guard({"DUALMIND_CI_ANDROID_PLAY_IMAGE": "1", **bad})
                self.assertEqual(result.returncode, 2)
                self.assertNotIn("SDK mock", result.stdout)

    def test_refuses_an_already_connected_adb_device_without_sdk(self):
        result = self.run_guard({"DUALMIND_CI_ANDROID_PLAY_IMAGE": "1", "OTHER_DEVICE": "1"})
        self.assertEqual(result.returncode, 2)
        self.assertIn("Refusing to use a runner with another ADB device", result.stderr)
        self.assertNotIn("SDK mock", result.stdout)

    def test_play_fallback_limits_framebuffer_without_accepting_incomplete_boot(self):
        result = self.run_guard({"DUALMIND_CI_ANDROID_PLAY_IMAGE": "1", "BOOT_FIXTURE": "1"})
        self.assertEqual(result.returncode, 1)
        self.assertIn("Android emulator exited before boot", result.stdout)
        self.assertNotIn("verifying emulator identity before installation", result.stdout)
        if "acceleration=off" in result.stdout:
            self.assertIn("boot budget=720s", result.stdout)
            self.assertIn("hw.lcd.width=540", result.stdout)
            self.assertIn("hw.lcd.height=960", result.stdout)
            self.assertNotIn("hw.lcd.width=1080", result.stdout)
        else:
            self.assertIn("boot budget=220s", result.stdout)
            self.assertIn("hw.lcd.width=1080", result.stdout)

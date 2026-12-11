from contextlib import redirect_stdout
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_qa_emulator_smoke as smoke


class AndroidRsaRuntimeTest(unittest.TestCase):
    def test_requires_exact_marker_from_fixture_in_the_installed_qa_apk(self):
        path = "/data/app/~~isolated=/com.danemadsen.maid.qa-qa_123=/base.apk"
        hit = "DUALMIND_CI_RSA_ART_V1 accepted-and-rejected"
        with patch.object(smoke, "adb", side_effect=["package:" + path + "\n", hit + "\n"]) as command:
            with redirect_stdout(io.StringIO()) as output:
                smoke.check_android_rsa_runtime()
            self.assertIn("Android ART verified", output.getvalue())
            self.assertEqual(command.call_args.args,
                             ("shell", "CLASSPATH=" + path, "/system/bin/app_process", "/system/bin",
                              "org.dualmind.loopbackqa.ChatGptPlanRsaVerifierSmoke"))
        with patch.object(smoke, "adb", side_effect=["package:" + path, hit + "\n" + hit]):
            with self.assertRaisesRegex(RuntimeError, "did not confirm both"):
                smoke.check_android_rsa_runtime()

    def test_rejects_split_wrong_package_and_shell_metacharacters(self):
        prefix = "package:/data/app/~~dir=/com.danemadsen.maid.qa-known="
        for path in [prefix + "/base.apk\npackage:" + prefix + "/split.apk", prefix + "/base.apk;x",
                     "package:/data/app/com.danemadsen.maid-real/base.apk", prefix + "/other.apk"]:
            with self.subTest(path=path), patch.object(smoke, "adb", return_value=path) as command:
                with self.assertRaisesRegex(RuntimeError, "one known QA base APK"):
                    smoke.check_android_rsa_runtime()
                self.assertEqual(command.call_count, 1)

    def test_expo_rsa_requires_ordered_markers_from_the_qa_process(self):
        def log(pid, phases):
            return "\n".join(f"I/ReactNativeJS( {pid}): DUALMIND_CI_ANDROID_RSA_EXPO_V1 {phase}"
                             for phase in phases)

        expected = ["entry", "mounted", "guarded", "verified"]
        foreign = log(43, ["failed"])
        with patch.object(smoke, "adb", side_effect=["Starting: Intent {}\n", "42\n",
                                                     log(42, expected) + "\n" + foreign]) as command:
            with redirect_stdout(io.StringIO()) as output:
                smoke.check_expo_rsa_runtime()
            self.assertIn("without network", output.getvalue())
            self.assertEqual(command.call_args.args[:4], ("logcat", "-d", "--pid", "42"))
        for phases in [["entry", "verified"], ["entry", "mounted", "refused"], expected + ["verified"]]:
            with self.subTest(phases=phases), patch.object(smoke, "adb",
                  side_effect=["Starting: Intent {}\n", "42\n", log(42, phases)]):
                with self.assertRaisesRegex(RuntimeError, "Unexpected isolated Expo RSA phases"):
                    smoke.check_expo_rsa_runtime()

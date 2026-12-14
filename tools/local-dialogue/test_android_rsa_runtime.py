from contextlib import redirect_stdout
import io
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_qa_emulator_smoke as smoke


class AndroidRsaRuntimeTest(unittest.TestCase):
    def test_app_tabs_marker_is_strict_and_bound_to_the_qa_process(self):
        hit = "I/ReactNativeJS( 123): DUALMIND_CI_ANDROID_TABS_V1 candidate-present"
        other = hit.replace("123", "456")
        self.assertEqual(smoke.expo_app_tabs_capability(other + "\n" + hit, "123"), "candidate-present")
        for log in (other, hit + " extra", hit + "\n" + hit, hit.replace("candidate-present", "local.qa.browser")):
            self.assertIsNone(smoke.expo_app_tabs_capability(log, "123"))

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

    def test_gguf_guard_art_requires_one_exact_success_marker_and_fixed_scratch(self):
        path = "/data/app/~~isolated=/com.danemadsen.maid.qa-qa_123=/base.apk"
        marker = "PASS: model import guard checks length and GGUF header without modifying files"
        with patch.object(smoke, "adb", side_effect=["package:" + path, marker]) as command:
            with redirect_stdout(io.StringIO()) as output:
                smoke.check_android_gguf_guard_runtime()
            self.assertIn("Android ART checked valid and malformed", output.getvalue())
            self.assertEqual(command.call_args.args,
                             ("shell", "CLASSPATH=" + path, "/system/bin/app_process", "/system/bin",
                              "com.danemadsen.maid.download.GgufImportGuardSmoke", "/data/local/tmp"))
        for wrong in ("", marker + "\n" + marker, "other fixture passed"):
            with patch.object(smoke, "adb", side_effect=["package:" + path, wrong]):
                with self.assertRaisesRegex(RuntimeError, "did not confirm the GGUF guard"):
                    smoke.check_android_gguf_guard_runtime()

    def test_gguf_guard_rejects_phone_before_adb(self):
        with patch.object(smoke, "PHONE", True), patch.object(smoke, "adb") as command:
            with self.assertRaisesRegex(RuntimeError, "requires the isolated emulator"):
                smoke.check_android_gguf_guard_runtime()
            command.assert_not_called()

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

        expected = ["entry", "registered", "render", "effect", "dispatch", "guarded", "bridge-loaded",
                    "verified", "catalog-continuity-verified", "oauth-cancel-verified",
                    "consent-preflight-verified", "secure-store-verified"]
        foreign = log(43, ["failed"])
        capability = "I/ReactNativeJS( 42): DUALMIND_CI_ANDROID_TABS_V1 no-candidate"
        with patch.object(smoke, "adb", side_effect=["Starting: Intent {}\n", "42\n",
                                                     log(42, expected) + "\n" + capability + "\n" + foreign, "", ""]) as command:
            with redirect_stdout(io.StringIO()) as output:
                smoke.check_expo_rsa_runtime()
            self.assertIn("Expo app HTTPS): no-candidate", output.getvalue())
            self.assertIn("two authorized offline turns", output.getvalue())
            self.assertIn("OAuth cancellation released a stalled offline token reader", output.getvalue())
            self.assertIn("consent preflight refused automatic and stale attempts", output.getvalue())
            self.assertIn("SecureStore persisted and removed a synthetic installation ID", output.getvalue())
            self.assertEqual(command.call_args_list[2].args[:4], ("logcat", "-d", "--pid", "42"))
            self.assertEqual(command.call_args.args[:6], ("logcat", "-d", "-b", "events", "--pid", "42"))
        for phases in [["entry", "verified"], expected[:5] + ["refused"], expected[:6] + ["verified"], expected[:7] + ["catalog-continuity-verified"], expected[:-3] + ["consent-preflight-verified", "oauth-cancel-verified", "secure-store-verified"], ["entry", "render"], expected + ["verified"]]:
            with self.subTest(phases=phases), patch.object(smoke, "adb",
                  side_effect=["Starting: Intent {}\n", "42\n", log(42, phases)]):
                with patch.object(smoke, "log_expo_rsa_startup"), self.assertRaisesRegex(
                        RuntimeError, "Unexpected isolated Expo RSA phases"):
                    smoke.check_expo_rsa_runtime()

    def test_missing_secure_store_marker_cannot_pass(self):
        phases = smoke.EXPO_RSA_PHASES
        lines = [f"I/ReactNativeJS(42): DUALMIND_CI_ANDROID_RSA_EXPO_V1 {phase}"
                 for phase in phases[:-1]]
        lines.append(f"I/ReactNativeJS(43): DUALMIND_CI_ANDROID_RSA_EXPO_V1 {phases[-1]}")
        with patch.object(smoke, "adb", side_effect=["Starting: Intent {}\n", "42", "\n".join(lines),
                                                    "", "", ""]), patch.object(
                smoke.time, "monotonic", side_effect=[100, 101, 102, 103, 250]), patch.object(smoke.time, "sleep"):
            with redirect_stdout(io.StringIO()) as output, self.assertRaisesRegex(
                    RuntimeError, "Isolated Expo RSA did not finish"):
                smoke.check_expo_rsa_runtime()
            self.assertNotIn("PASS:", output.getvalue())

    def test_activity_evidence_requires_the_exact_pid_and_component(self):
        def event(tag, pid, activity):
            return f"I/{tag:22}({pid:5}): [-123,{activity},performLifecycle,53]"

        create = "wm_on_create_called"
        resume = "wm_on_resume_called"
        klass = smoke.QA + ".MainActivity"
        unrelated = [
            event(resume, 420, klass),
            event(resume, 42, klass + "Proxy"),
            event(resume, 42, "com.danemadsen.maid.MainActivity"),
            event("other", 42, klass),
        ]
        for valid, expected in [
            ([], "no-qa-activity-event"),
            ([event(create, 42, klass)], "activity-created"),
            ([event(resume, 42, klass)], "activity-resumed-without-create-event"),
            ([event(create, 42, klass), event(resume, 42, smoke.QA + "/.MainActivity")],
             "activity-created-and-resumed"),
        ]:
            with self.subTest(expected=expected), patch.object(
                    smoke, "adb", return_value="\n".join(unrelated + valid)):
                self.assertEqual(smoke.expo_rsa_activity_state("42"), expected)

    def test_activity_diagnostic_handles_no_process_and_unavailable_buffer(self):
        with patch.object(smoke, "adb") as command:
            self.assertEqual(smoke.expo_rsa_activity_state(None), "no-qa-process")
            command.assert_not_called()
        with patch.object(smoke, "adb", side_effect=subprocess.TimeoutExpired("logcat", 5)):
            self.assertEqual(smoke.expo_rsa_activity_state("42"), "activity-events-unavailable")

    def test_expired_expo_launch_reports_native_activity_separately_from_js(self):
        lifecycle = f"I/wm_on_create_called(  42): [19,{smoke.QA}.MainActivity,performCreate,53]"
        with patch.object(smoke, "adb", side_effect=[
                "Starting: Intent {}\n", "42", "", "I/DualMindQaRn(42): bundle-start\n", lifecycle, ""]), patch.object(
                smoke.time, "monotonic", side_effect=[100, 101, 102, 103, 186]), patch.object(smoke.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, r"phases=\[\], activity=activity-created, crash=no-qa-crash-marker"):
                smoke.check_expo_rsa_runtime()

    def test_native_rn_evidence_accepts_only_exact_pid_tag_and_known_markers(self):
        log = "\n".join([
            "I/DualMindQaRn (   42): listener-installed",
            "I/DualMindQaRn (  420): bundle-end",
            "I/DualMindQaRnFake(42): bundle-end",
            "I/DualMindQaRn (   42): bundle-start",
            "I/DualMindQaRn (   42): bundle-end with arbitrary details",
        ])
        with patch.object(smoke, "adb", return_value=log):
            self.assertEqual(smoke.expo_rsa_bundle_phases("42"), ["listener-installed", "bundle-start"])
        with patch.object(smoke, "adb", side_effect=subprocess.TimeoutExpired("logcat", 5)):
            self.assertEqual(smoke.expo_rsa_bundle_phases("42"), "bundle-log-unavailable")

    def test_only_new_valid_progress_extends_software_startup_under_hard_cap(self):
        with redirect_stdout(io.StringIO()) as events:
            budget = smoke.ExpoRsaStartBudget(start=0, software=True)
            self.assertEqual(budget.deadline, 85)
            budget.observe(60, ["listener-installed"], [])
            self.assertEqual(budget.deadline, 85)
            budget.observe(77, ["bundle-start"], [])
            self.assertEqual(budget.deadline, 85)  # Not an ordered prefix.
            budget.observe(65, ["listener-installed", "bundle-start"], [])
            self.assertEqual(budget.deadline, 130)
            budget.observe(129, ["listener-installed", "bundle-start"], ["registered"])
            self.assertEqual(budget.deadline, 130)  # Duplicate native marker and invalid JS prefix.
            budget.observe(129, smoke.NATIVE_RSA_PHASES, ["entry"])
            self.assertEqual(budget.deadline, 145)
            budget.observe(143, smoke.NATIVE_RSA_PHASES, smoke.EXPO_RSA_PHASES[:4])
            self.assertEqual(budget.deadline, 145)
        self.assertIn("t+65.0s native: bundle-start", events.getvalue())
        self.assertEqual(events.getvalue().count("native: bundle-start"), 1)

    def test_observed_tcg_bundle_start_gets_one_bounded_grace_period(self):
        with redirect_stdout(io.StringIO()):
            budget = smoke.ExpoRsaStartBudget(start=0, software=True)
            phases = ["listener-installed", "bundle-start"]
            budget.observe(11.2, phases[:1], [])
            budget.observe(48.5, phases, [])
            self.assertEqual(budget.deadline, 113.5)
            budget.observe(110, phases, [])
            self.assertEqual(budget.deadline, 113.5)
            budget.observe(113, smoke.NATIVE_RSA_PHASES, [])
            self.assertEqual(budget.deadline, 145)

    def test_fast_emulator_keeps_existing_deadline(self):
        with redirect_stdout(io.StringIO()):
            budget = smoke.ExpoRsaStartBudget(start=10, software=False)
            budget.observe(92, smoke.NATIVE_RSA_PHASES, ["entry"])
        self.assertEqual(budget.deadline, 95)

import runpy
import unittest
from pathlib import Path
from unittest.mock import patch

phone = runpy.run_path(str(Path(__file__).resolve().parents[1] / "android_qa_emulator_smoke.py"))
state = phone["phone_state"]
AWAKE = "\n  mWakefulness=Awake\n  mLastInteractivePowerHintTime=123 (640000 ms ago)"
QA_WINDOW = "\n    mCurrentFocus=Window{f019 u0 com.danemadsen.maid.qa/.MainActivity}\n"


class PhoneGuardTest(unittest.TestCase):
    def test_idle_qa_is_eligible(self):
        self.assertEqual(state(AWAKE, QA_WINDOW, check_idle=True), "ready")

    def test_display_not_awake_does_not_read_window_or_send_input(self):
        guard_globals = phone["require_phone_screen"].__globals__
        with patch.dict(guard_globals, {"PHONE": True}), patch.dict(
                guard_globals, {"adb": unittest.mock.Mock(return_value=AWAKE.replace("Awake", "Dozing"))}):
            with self.assertRaisesRegex(phone["PhoneUnavailable"], "screen-not-awake"):
                phone["input_event"]("tap", "10", "20")
            guard_globals["adb"].assert_called_once_with("shell", "dumpsys", "power")

    def test_other_window_is_never_eligible(self):
        self.assertEqual(state(AWAKE, QA_WINDOW.replace(".maid.qa", ".maid"), check_idle=True), "qa-not-focused")
        self.assertEqual(state(AWAKE, "", check_idle=True), "qa-not-focused")

    def test_neither_recent_nor_unknown_interaction_counts_as_idle(self):
        for power in (AWAKE.replace("640000", "5000"), "\n  mWakefulness=Awake\n"):
            self.assertEqual(state(power, QA_WINDOW, check_idle=True), "recent-or-unknown-interaction")

    def test_after_own_input_only_checks_awake_qa_foreground(self):
        self.assertEqual(state(AWAKE.replace("640000", "5000"), QA_WINDOW, check_idle=False), "ready")


if __name__ == "__main__":
    unittest.main()

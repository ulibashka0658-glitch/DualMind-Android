import runpy
import unittest
from pathlib import Path
from unittest.mock import patch

phone = runpy.run_path(str(Path(__file__).resolve().parents[1] / "android_qa_emulator_smoke.py"))
state = phone["phone_state"]
AWAKE = "\n  mWakefulness=Awake\n  mLastInteractivePowerHintTime=123 (640000 ms ago)"
QA_WINDOW = "\n    mCurrentFocus=Window{f019 u0 com.danemadsen.maid.qa/.MainActivity}\n"


class PhoneGuardTest(unittest.TestCase):
    def test_empty_and_unrelated_adb_lists_are_not_expected_transport(self):
        for listing in ("List of devices attached\n", "emulator-5554 device\n"):
            with self.assertRaisesRegex(phone["PhoneUnavailable"], "^expected-adb-transport-not-listed$"):
                phone["select_phone_transport"](listing)

    def test_expected_transport_can_be_seen_but_unavailable(self):
        for status in ("offline", "unauthorized"):
            with self.assertRaisesRegex(phone["PhoneUnavailable"], "^expected-adb-transport-not-authorized-or-offline$"):
                phone["select_phone_transport"](f"198.18.0.1:12345 {status}\n")

    def test_multiple_authorized_expected_transports_are_still_rejected(self):
        with self.assertRaisesRegex(phone["PhoneUnavailable"], "^exact-authorized-ADB-transport-not-unique$"):
            phone["select_phone_transport"]("198.18.0.1:12345 device\n198.18.0.1:54321 device\n")

    def test_only_one_authorized_expected_transport_is_selected(self):
        listing = "emulator-5554 device\n198.18.0.1:12345 device\n198.18.0.1:54321 offline\n"
        self.assertEqual(phone["select_phone_transport"](listing), "198.18.0.1:12345")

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

    def test_phone_requires_exactly_one_owner_main_activity(self):
        full = QA_WINDOW.replace("/.MainActivity", "/com.danemadsen.maid.qa.MainActivity")
        self.assertEqual(state(AWAKE, full, check_idle=True), "ready")
        other = QA_WINDOW.replace(".maid.qa", ".maid")
        rejected = (
            QA_WINDOW.replace(".MainActivity", ".MainActivityProxy"),
            QA_WINDOW.replace("u0", "u10"),
            QA_WINDOW + QA_WINDOW,
            QA_WINDOW + other,
            other + QA_WINDOW,
            QA_WINDOW + "\n    mCurrentFocus=null\n",
        )
        for windows in rejected:
            with self.subTest(windows=windows):
                self.assertEqual(state(AWAKE, windows, check_idle=True), "qa-not-focused")

    def test_rechecks_unambiguous_focus_before_every_phone_tap(self):
        guard_globals = phone["require_phone_screen"].__globals__
        adb = unittest.mock.Mock(side_effect=[AWAKE, QA_WINDOW, "", AWAKE, QA_WINDOW + QA_WINDOW])
        with patch.dict(guard_globals, {"PHONE": True, "adb": adb}):
            phone["input_event"]("tap", "10", "20")
            with self.assertRaisesRegex(phone["PhoneUnavailable"], "qa-not-focused"):
                phone["input_event"]("tap", "30", "40")
        self.assertEqual([x.args for x in adb.call_args_list if x.args[:2] == ("shell", "input")],
                         [("shell", "input", "tap", "10", "20")])

    def test_neither_recent_nor_unknown_interaction_counts_as_idle(self):
        for power in (AWAKE.replace("640000", "5000"), "\n  mWakefulness=Awake\n"):
            self.assertEqual(state(power, QA_WINDOW, check_idle=True), "recent-or-unknown-interaction")

    def test_after_own_input_only_checks_awake_qa_foreground(self):
        self.assertEqual(state(AWAKE.replace("640000", "5000"), QA_WINDOW, check_idle=False), "ready")


if __name__ == "__main__":
    unittest.main()

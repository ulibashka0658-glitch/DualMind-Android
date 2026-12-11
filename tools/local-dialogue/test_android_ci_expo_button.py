"""Selector and no-network-before-tap checks with Android calls stubbed."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_qa_emulator_smoke as smoke


def tree(*, duplicate=False, package=smoke.QA, id_qualified=False, enabled=True, exact=True):
    control_id = "dualmind-local-text-check" if exact else "not-the-test-id"
    if id_qualified:
        control_id = f"{package}:id/{control_id}"
    root = ET.Element("hierarchy")
    for _ in range(2 if duplicate else 1):
        ET.SubElement(root, "node", {
            "package": package, "resource-id": control_id, "text": "Local text check",
            "enabled": str(enabled).lower(), "clickable": "true", "bounds": "[10,20][90,60]",
        })
    return root


class IsolatedExpoButtonTest(unittest.TestCase):
    def test_selects_only_unique_enabled_exact_qa_id(self):
        for qualified in (False, True):
            self.assertEqual(smoke.isolated_button_point(tree(id_qualified=qualified)), (50, 40))
        for options in ({"duplicate": True}, {"package": "another.app"}, {"enabled": False}, {"exact": False}):
            with self.subTest(options=options):
                self.assertIsNone(smoke.isolated_button_point(tree(**options)))

    def test_checks_focus_idle_marker_and_fixture_before_tap(self):
        for fixture_log, should_tap in (("ready", True), ("local-text: ci-ready", False)):
            with (
                self.subTest(should_tap=should_tap),
                patch.object(smoke, "wait_for_software_qa_window") as focus,
                patch.object(smoke, "first_software_hierarchy", return_value=tree()),
                patch.object(smoke, "adb", side_effect=[
                    "42",
                    "I/ReactNativeJS( 42): DUALMIND_CI_EXPO_BUTTON_V1 mounted\n",
                ]),
                patch.object(smoke, "input_event") as tap,
            ):
                if should_tap:
                    self.assertEqual(smoke.press_isolated_button(lambda: fixture_log), "42")
                    tap.assert_called_once_with("tap", "50", "40")
                else:
                    with self.assertRaisesRegex(RuntimeError, "contacted before the tap"):
                        smoke.press_isolated_button(lambda: fixture_log)
                    tap.assert_not_called()
                focus.assert_called_once()

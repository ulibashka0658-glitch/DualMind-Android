"""Regression checks for a slow Android QA emulator's initial UI read."""
import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

spec = importlib.util.spec_from_file_location(
    "android_qa_smoke", Path(__file__).resolve().parents[1] / "android_qa_emulator_smoke.py"
)
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


class InitialSoftwareHierarchyTest(unittest.TestCase):
    def setUp(self):
        self.dump_timeout = subprocess.TimeoutExpired(["adb", "shell", "uiautomator", "dump"], 30)

    def test_retries_dump_once_with_a_fresh_path_before_touching_ui(self):
        paths = []

        def adb(*args, timeout=15):
            if args[:3] == ("shell", "uiautomator", "dump"):
                self.assertEqual(timeout, 30)
                paths.append(args[-1])
                if len(paths) == 1:
                    raise self.dump_timeout
            elif args[:2] == ("exec-out", "cat"):
                self.assertEqual(args[-1], paths[-1])
                return "<hierarchy/>"
            else:
                self.assertEqual(args[:3], ("shell", "rm", "-f"))
                self.assertEqual(timeout, 4)

        with patch.object(smoke, "adb", side_effect=adb), patch.object(smoke.time, "sleep") as pause:
            self.assertEqual(smoke.first_software_hierarchy().tag, "hierarchy")
            pause.assert_called_once_with(2)
        self.assertEqual(len(set(paths)), 2)

    def test_stops_after_second_timeout_and_does_not_retry_other_adb_timeouts(self):
        with patch.object(smoke, "hierarchy", side_effect=self.dump_timeout) as dump, patch.object(smoke.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "timed out twice"):
                smoke.first_software_hierarchy()
            self.assertEqual(dump.call_count, 2)
        other = subprocess.TimeoutExpired(["adb", "exec-out", "cat"], 15)
        with patch.object(smoke, "hierarchy", side_effect=other) as dump:
            with self.assertRaises(subprocess.TimeoutExpired):
                smoke.first_software_hierarchy()
            dump.assert_called_once()

    def test_only_explicit_cold_start_uses_software_read(self):
        result = ET.fromstring(
            '<hierarchy><node package="com.danemadsen.maid.qa" text="Diagnostics and connection" '
            'clickable="true" enabled="true" bounds="[10,12][20,22]"/></hierarchy>'
        )
        with (patch.object(smoke, "adb", return_value="Physical size: 1080x2000"),
              patch.object(smoke, "hierarchy", return_value=result) as standard,
              patch.object(smoke, "first_software_hierarchy", return_value=result) as cold,
              patch.object(smoke, "wait_for_software_qa_window") as focus,
              patch.object(smoke, "input_event") as keys):
            self.assertEqual(smoke.find(smoke.DIAGNOSTICS, software_cold_start=True), (15, 17))
            self.assertEqual(smoke.find(smoke.DIAGNOSTICS), (15, 17))
            cold.assert_called_once()
            focus.assert_called_once()
            standard.assert_called_once()
            keys.assert_not_called()

    def test_cleanup_timeout_does_not_mask_original_dump_timeout(self):
        cleanup = subprocess.TimeoutExpired(["adb", "shell", "rm"], 4)
        with patch.object(smoke, "adb", side_effect=[self.dump_timeout, cleanup]):
            with self.assertRaises(subprocess.TimeoutExpired) as ctx:
                smoke.hierarchy(dump_timeout=30)
        self.assertIs(ctx.exception, self.dump_timeout)

    def test_waits_until_qa_owns_the_focused_window(self):
        launcher = "mCurrentFocus=Window{1 u0 com.android.launcher3/.Launcher}"
        qa = "mCurrentFocus=Window{2 u0 com.danemadsen.maid.qa/.MainActivity}"
        with (patch.object(smoke, "adb", side_effect=[launcher, qa]) as windows,
              patch.object(smoke.time, "sleep") as pause):
            smoke.wait_for_software_qa_window()
        self.assertEqual(windows.call_count, 2)
        self.assertEqual(windows.call_args.args, ("shell", "dumpsys", "window", "displays"))
        self.assertLessEqual(windows.call_args.kwargs["timeout"], 6)
        pause.assert_called_once()

    def test_does_not_read_hierarchy_when_qa_never_gets_focus(self):
        launcher = "mCurrentFocus=Window{1 u0 com.android.launcher3/.Launcher}"
        with (patch.object(smoke, "adb", side_effect=["1080x2000", launcher]),
              patch.object(smoke.time, "monotonic", side_effect=[0, 0, 45, 45]),
              patch.object(smoke.time, "sleep"),
              patch.object(smoke, "first_software_hierarchy") as tree,
              patch.object(smoke, "input_event") as keys):
            with self.assertRaisesRegex(RuntimeError, "other-window-focused"):
                smoke.find(smoke.DIAGNOSTICS, software_cold_start=True)
            tree.assert_not_called()
            keys.assert_not_called()

    def test_second_initial_dump_gets_room_when_first_contains_no_qa_node(self):
        launcher = ET.fromstring('<hierarchy><node package="com.android.launcher3"/></hierarchy>')
        qa = ET.fromstring(
            '<hierarchy><node package="com.danemadsen.maid.qa" text="Diagnostics and connection" '
            'clickable="true" enabled="true" bounds="[10,12][20,22]"/></hierarchy>'
        )
        with (patch.object(smoke, "adb", return_value="1080x2000"),
              patch.object(smoke, "wait_for_software_qa_window"),
              patch.object(smoke.time, "sleep"),
              patch.object(smoke, "first_software_hierarchy", return_value=launcher),
              patch.object(smoke, "hierarchy", return_value=qa) as dump,
              patch.object(smoke, "input_event") as keys):
            self.assertEqual(smoke.find(smoke.DIAGNOSTICS, software_cold_start=True), (15, 17))
            dump.assert_called_once_with(dump_timeout=30)
            keys.assert_not_called()

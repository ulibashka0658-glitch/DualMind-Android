from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, call, patch
from xml.etree import ElementTree as ET

module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "android_qa_emulator_smoke.py"))
run = module["check_field_qa"]
state = run.__globals__
QA = module["QA"]
TITLE = module["FIELD_PROBE"][0]
BODY = module["FIELD_RECEIVED"][0]
QA_FOCUS = f"mCurrentFocus=Window{{2 u0 {QA}/.MainActivity}}"
OTHER_FOCUS = "mCurrentFocus=Window{3 u0 com.android.launcher3/.Launcher}"



def tree(*, body=None, package=QA, exact=True):
    root = ET.Element("hierarchy")
    ET.SubElement(root, "node", {"text": TITLE, "package": package,
                               "resource-id": "dualmind-field-two-turns" if exact else "other",
                               "enabled": "true", "clickable": "true", "bounds": "[20,30][60,50]"})
    if body:
        ET.SubElement(root, "node", {"text": body, "package": package})
    return root


class FieldQaTest(unittest.TestCase):
    def drive(self, hierarchies, *, airplane="1", focus=(QA_FOCUS, QA_FOCUS)):
        windows = iter(focus)
        def adb(*args, **_):
            if args[-2:] == ("window", "displays"):
                return next(windows)
            if args[-1] == "airplane_mode_on":
                return airplane
            if args[-1] == "wifi_on":
                return "0"
            return "Starting: Intent {}" if "start" in args else ""

        return patch.dict(state, {
            "adb": Mock(side_effect=adb), "find": Mock(return_value=(13, 23)),
            "hierarchy": Mock(side_effect=hierarchies), "input_event": Mock(), "print": Mock(),
        })

    def test_requires_id_and_package_not_just_a_matching_label(self):
        for candidate in (tree(exact=False), tree(package="com.example.other")):
            self.assertIsNone(module["point"](candidate, module["FIELD_PROBE"]))
        self.assertEqual(module["point"](tree(), module["FIELD_PROBE"]), (40, 40))

    def test_refuses_foreign_success_and_rejects_stale_result_before_button(self):
        self.assertEqual(module["field_result"](tree(body=BODY, package="other")), "pending")
        with self.drive([tree(body=BODY)]):
            with self.assertRaisesRegex(RuntimeError, "before the tap"):
                run(software_emulator=True)
            self.assertEqual(state["input_event"].call_args_list, [call("tap", "13", "23")])

    def test_uses_field_only_startup_budget_and_one_tap(self):
        with self.drive([tree(), tree(body=BODY)]):
            run(software_emulator=True)
            state["find"].assert_any_call(module["DIAGNOSTICS"], software_cold_start=True, startup_timeout=120)
            self.assertEqual(state["input_event"].call_args_list, [call("tap", "13", "23"), call("tap", "40", "40")])
            state["adb"].assert_any_call("shell", "am", "start", "-a", "android.intent.action.VIEW",
                                         "-d", "dualmind-qa://settings", "-n", f"{QA}/.MainActivity", timeout=30)

    def test_stops_before_launch_when_emulator_not_offline(self):
        with self.drive([], airplane="0"):
            with self.assertRaisesRegex(RuntimeError, "airplane mode"):
                run(software_emulator=True)
            state["find"].assert_not_called()
            state["input_event"].assert_not_called()

    def test_startup_error_does_not_tap_and_reports_only_classifications(self):
        def adb(*args, **_):
            if "pidof" in args:
                return "42"
            if args[-2:] == ("dumpsys", "input"):
                return f"  FocusedDisplayId: 0\n  FocusedWindows:\n    displayId=0, name='{QA}/.MainActivity'\n"
            if "power" in args:
                return "mWakefulness=Awake\nraw power details should not appear\n"
            return "0" if args[-1] == "wifi_on" else "1" if args[-1] == "airplane_mode_on" else "Starting: Intent {}"

        output = Mock()
        with patch.dict(state, {
            "adb": Mock(side_effect=adb), "find": Mock(side_effect=RuntimeError("no focused window")),
            "input_event": Mock(), "expo_rsa_activity_state": Mock(return_value="activity-created"),
            "transport_crash_state": Mock(return_value="no-qa-crash-marker"), "print": output,
        }):
            with self.assertRaisesRegex(RuntimeError, "no focused window"):
                run(software_emulator=True)
            state["input_event"].assert_not_called()
            state["expo_rsa_activity_state"].assert_called_once_with("42")
            output.assert_any_call("Field QA startup: display=awake; qa=process-present; "
                                   "activity=activity-created; input=qa-main-window; crash=no-qa-crash-marker", flush=True)


    def test_exact_focused_window_is_rechecked_before_each_tap(self):
        for focus, prior in (
            ((OTHER_FOCUS,), []),
            ((QA_FOCUS, OTHER_FOCUS), [call("tap", "13", "23")]),
            ((QA_FOCUS + "\n" + OTHER_FOCUS,), []),
            ((f"mCurrentFocus=Window{{2 u0 {QA}/.MainActivityProxy}}",), []),
        ):
            with self.subTest(focus=focus), self.drive([tree()], focus=focus):
                with self.assertRaisesRegex(RuntimeError, "no field tap sent"):
                    run(software_emulator=True)
                self.assertEqual(state["input_event"].call_args_list, prior)

    def test_input_focus_distinguishes_active_qa_from_missing_or_foreign_targets(self):
        def dump(name, *, display_id=0, target_display=0):
            return (f"  FocusedDisplayId: {display_id}\n"
                    f"  FocusedWindows:\n    displayId={target_display}, name='{name}'\n"
                    f"  FocusRequests:\n    displayId=0, name='{QA}/.MainActivity' result='OK'\n")
        classify = module["field_input_focus"]
        self.assertEqual(classify(dump(f"{QA}/{QA}.MainActivity")), "qa-main-window")
        self.assertEqual(classify(dump("private window name")), "other-input-window")
        self.assertEqual(classify(dump(f"{QA}/.MainActivity", display_id=1)), "non-default-display")
        self.assertEqual(classify(dump(f"{QA}/.MainActivity", target_display=1)), "no-default-input-window")
        self.assertEqual(classify("  FocusedDisplayId: 0\n  FocusedWindows: <none>\n"), "no-input-window")
        self.assertEqual(classify("  FocusedDisplayId: 0\n"), "unrecognized")
        self.assertEqual(classify(dump(f"{QA}/.MainActivity") + "  FocusedDisplayId: 0\n"), "unrecognized")

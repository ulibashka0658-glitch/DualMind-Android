"""Reject misleading or incomplete two-turn native fixture evidence."""
from contextlib import contextmanager, redirect_stdout
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_qa_emulator_smoke as smoke


class AndroidCiExpoContinuityTest(unittest.TestCase):
    def test_requires_exact_two_turn_event_order_and_no_refusal(self):
        events = [
            "ci-ready", "request-seen", "turn-1-accepted", "completed-frame-sent",
            "request-seen", "turn-2-accepted", "completed-frame-sent",
        ]

        def complete(rows):
            return smoke.continuity_fixture_complete("\n".join(f"local-text: {event}" for event in rows))

        self.assertTrue(complete(events))
        self.assertFalse(complete(events[:-1]))
        self.assertFalse(complete(events + ["request-refused"]))
        self.assertFalse(complete([*events[:4], *reversed(events[4:])]))


    def test_driver_requires_the_continuity_marker_from_the_qa_pid(self):
        @contextmanager
        def fixture(**kwargs):
            self.assertEqual(kwargs, {"ci_ready": True, "continuity": True})
            yield lambda: "\n".join("local-text: " + line for line in [
                "ci-ready", "request-seen", "turn-1-accepted", "completed-frame-sent",
                "request-seen", "turn-2-accepted", "completed-frame-sent",
            ])

        for marker, rsa in ((True, True), (False, True), (True, False)):
            with self.subTest(marker=marker, rsa=rsa):
                def adb(*args, **kwargs):
                    if args[:2] == ("shell", "am"):
                        return "Starting: Intent {}"
                    if args[:2] == ("shell", "pidof"):
                        return "42"
                    self.assertEqual(args[:4], ("logcat", "-d", "--pid", "42"))
                    return ("I/ReactNativeJS( 42): DUALMIND_CI_EXPO_TRANSPORT_V1 started\n"
                            "I/ReactNativeJS( 42): DUALMIND_CI_EXPO_TRANSPORT_V1 completed\n"
                            + ("I/ReactNativeJS( 42): DUALMIND_CI_EXPO_CONTINUITY_V1\n" if marker else "")
                            + ("I/ReactNativeJS( 42): DUALMIND_CI_ANDROID_RSA_V1 verified\n" if rsa else ""))

                with patch.object(smoke, "adb", side_effect=adb), patch.object(smoke, "text_fixture", fixture):
                    if marker and rsa:
                        with redirect_stdout(io.StringIO()) as output:
                            smoke.check_text_transport(continuity=True)
                        self.assertIn("carried the first synthetic reply", output.getvalue())
                        self.assertIn("RSA bridge accepted", output.getvalue())
                    else:
                        with self.assertRaisesRegex(RuntimeError, "No matching isolated Expo continuity entry"
                                                    if not marker else "No matching isolated Android RSA result"):
                            smoke.check_text_transport(continuity=True)

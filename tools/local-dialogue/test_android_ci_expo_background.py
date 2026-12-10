"""Check cancellation evidence without depending on an Android device."""
from contextlib import contextmanager, redirect_stdout
import io
import http.client
import json
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch

from chatgpt_plan_expo_probe import CiHeldTextProbeHandler, EXPECTED_REQUEST
from expo_loopback_probe import ProbeServer

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_qa_emulator_smoke as smoke


class AndroidCiExpoBackgroundTest(unittest.TestCase):
    def driver(self, *, marker=True, close_early=False):
        before = ["local-text: ci-ready", "local-text: first-chunk"]
        if close_early:
            before.append("local-text: peer-closed")
        result = list(before)
        home = []

        @contextmanager
        def fixture(**kwargs):
            self.assertEqual(kwargs, {"hold_open": True, "ci_ready": True})
            yield lambda: "\n".join(result)

        def adb(*args, **kwargs):
            if args[:2] == ("shell", "pidof"):
                return "42"
            if args[:2] == ("shell", "input"):
                self.assertEqual(args[-1], "KEYCODE_HOME")
                home.append(True)
                result.append("local-text: peer-closed")
            if args[0] == "logcat":
                self.assertIn("42", args)
                return ("I/ReactNativeJS( 42): DUALMIND_CI_EXPO_TRANSPORT_V1 started\n"
                        + ("I/ReactNativeJS( 42): DUALMIND_CI_EXPO_TRANSPORT_V1 background-cancel\n" if marker else ""))
            return ""

        with patch.object(smoke, "adb", side_effect=adb), patch.object(smoke, "text_fixture", fixture):
            if close_early:
                with self.assertRaisesRegex(RuntimeError, "was not open before Home"):
                    smoke.check_text_transport_background()
                self.assertEqual(home, [])
            elif not marker:
                with self.assertRaisesRegex(RuntimeError, "did not confirm AppState"):
                    smoke.check_text_transport_background()
            else:
                with redirect_stdout(io.StringIO()) as out:
                    smoke.check_text_transport_background()
                self.assertIn("PASS", out.getvalue())
                self.assertEqual(home, [True])

    def test_requires_matching_app_marker_and_peer_close(self):
        self.driver()
        self.driver(marker=False)

    def test_does_not_press_home_after_early_disconnect(self):
        self.driver(close_early=True)

    def test_held_ci_stream_emits_delta_and_observes_client_close(self):
        events = []

        class RecordingHeld(CiHeldTextProbeHandler):
            def report(self, event_name):
                events.append(event_name)

        with ProbeServer(("127.0.0.1", 0), lifetime=3, handler=RecordingHeld) as server:
            worker = threading.Thread(target=server.run, daemon=True)
            worker.start()
            ready = http.client.HTTPConnection(*server.server_address, timeout=1)
            ready.request("GET", "/ci-ready")
            with ready.getresponse() as res:
                self.assertEqual(res.status, 204)
                res.read()
            ready.close()
            client = http.client.HTTPConnection(*server.server_address, timeout=1)
            client.request("POST", "/completed", body=json.dumps(EXPECTED_REQUEST),
                           headers={"Content-Type": "application/json"})
            with client.getresponse() as res:
                self.assertEqual(res.status, 200)
                self.assertIn(b"response.output_text.delta", res.fp.readline())
            client.close()
            worker.join(timeout=3)
            self.assertFalse(worker.is_alive())
        self.assertEqual(events, ["ci-ready", "first-chunk", "peer-closed"])

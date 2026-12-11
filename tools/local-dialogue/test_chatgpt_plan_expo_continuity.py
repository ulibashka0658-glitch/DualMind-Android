"""Exercise the synthetic continuity fixture through real loopback requests."""
import http.client
import json
import threading
import unittest

from chatgpt_plan_expo_probe import (
    CiContinuityTextProbeHandler, ContinuityProbeServer, EXPECTED_REQUEST,
    FOLLOWUP, FOLLOWUP_TEXT, TEXT,
)


class ChatGptPlanExpoContinuityTest(unittest.TestCase):
    def exchange(self, second):
        events = []

        class RecordingHandler(CiContinuityTextProbeHandler):
            def report(self, event_name):
                events.append(event_name)

        with ContinuityProbeServer(("127.0.0.1", 0), lifetime=3, handler=RecordingHandler) as server:
            worker = threading.Thread(target=server.run, daemon=True)
            worker.start()

            def request(body=None):
                connection = http.client.HTTPConnection(*server.server_address, timeout=1)
                try:
                    if body is None:
                        connection.request("GET", "/ci-ready")
                    else:
                        connection.request("POST", "/completed", body=json.dumps(body).encode(),
                                           headers={"Content-Type": "application/json"})
                    response = connection.getresponse()
                    return response.status, response.read()
                finally:
                    connection.close()

            try:
                self.assertEqual(request(), (204, b""))
                status, wire = request(EXPECTED_REQUEST)
                self.assertEqual(status, 200)
                delta, completed = [json.loads(frame[6:]) for frame in wire.decode().strip().split("\n\n")]
                first = delta["delta"]
                self.assertRegex(first, f"^{TEXT} [a-f0-9]{{24}}$")
                self.assertEqual(completed["response"]["output"][0]["content"][0]["text"], first)
                result = request(second(first))
            finally:
                worker.join(timeout=3)
                self.assertFalse(worker.is_alive())
                self.assertEqual(server.count, 3)
        return result, events

    @staticmethod
    def followup(first):
        return {**EXPECTED_REQUEST, "input": [
            *EXPECTED_REQUEST["input"],
            {"role": "assistant", "content": first},
            {"role": "user", "content": FOLLOWUP},
        ]}

    def test_followup_requires_reply_from_this_fixture_session(self):
        (code, wire), events = self.exchange(self.followup)
        self.assertEqual(code, 200)
        _, completed = [json.loads(frame[6:]) for frame in wire.decode().strip().split("\n\n")]
        self.assertEqual(completed["response"]["output"][0]["content"][0]["text"], FOLLOWUP_TEXT)
        self.assertEqual(events, [
            "ci-ready", "request-seen", "turn-1-accepted", "completed-frame-sent",
            "request-seen", "turn-2-accepted", "completed-frame-sent",
        ])

    def test_rejects_repeated_first_turn_wrong_reply_and_reordered_context(self):
        def reordered(first):
            request = self.followup(first)
            request["input"].reverse()
            return request

        for invalid in (
            lambda _: EXPECTED_REQUEST,
            lambda first: self.followup(first[:-1] + ("0" if first[-1] != "0" else "1")),
            reordered,
        ):
            with self.subTest(invalid=invalid):
                (code, _), events = self.exchange(invalid)
                self.assertEqual(code, 400)
                self.assertEqual(events[-2:], ["request-seen", "request-refused"])
                self.assertNotIn("turn-2-accepted", events)

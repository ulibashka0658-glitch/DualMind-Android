import http.client
import json
import threading
import unittest

from chatgpt_plan_expo_probe import EXPECTED_REQUEST, TEXT, TextProbeHandler
from expo_loopback_probe import ProbeServer


class ChatGptPlanExpoProbeTest(unittest.TestCase):
    def send(self, body, *, path="/completed", **headers):
        with ProbeServer(("127.0.0.1", 0), lifetime=3, handler=TextProbeHandler) as server:
            worker = threading.Thread(target=server.handle_request, daemon=True)
            worker.start()
            connection = http.client.HTTPConnection(*server.server_address, timeout=2)
            try:
                connection.request("POST", path, body=body, headers={
                    "Content-Type": "application/json", **headers,
                })
                response = connection.getresponse()
                return response.status, response.getheader("Content-Type"), response.read()
            finally:
                connection.close()
                worker.join(timeout=2)

    def test_exact_fixture_returns_completed_utf8(self):
        status, mime, wire = self.send(json.dumps(EXPECTED_REQUEST, ensure_ascii=False).encode())
        self.assertEqual((status, mime), (200, "text/event-stream"))
        events = [json.loads(frame[6:]) for frame in wire.decode().strip().split("\n\n")]
        self.assertEqual([x["type"] for x in events], ["response.output_text.delta", "response.completed"])
        self.assertEqual(events[0]["delta"], TEXT)
        self.assertEqual(events[1]["response"]["output"][0]["content"][0]["text"], TEXT)

    def test_forbids_cookies_headers_new_context_and_path(self):
        encoded = json.dumps(EXPECTED_REQUEST).encode()
        for options in ({"Cookie": "fixture=1"}, {"Authorization": "fixture"}, {"path": "/elsewhere"}):
            with self.subTest(options=options):
                self.assertEqual(self.send(encoded, **options)[0], 400)
        for body in (
            json.dumps({**EXPECTED_REQUEST, "stream": 1}).encode(),
            json.dumps({**EXPECTED_REQUEST, "input": [{"role": "user", "content": "not fixture"}]}).encode(),
            b"x" * 1025,
        ):
            with self.subTest(length=len(body)):
                self.assertEqual(self.send(body)[0], 400)

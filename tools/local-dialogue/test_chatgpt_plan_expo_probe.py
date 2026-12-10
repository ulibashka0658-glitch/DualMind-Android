import http.client
import json
import socket
import threading
import unittest

from chatgpt_plan_expo_probe import EXPECTED_REQUEST, TEXT, CiTextProbeHandler, HeldTextProbeHandler, TextProbeHandler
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

    def test_refuses_duplicate_request_fields_even_if_final_value_matches(self):
        valid = json.dumps(EXPECTED_REQUEST)
        duplicate_root = '{"input":[], ' + valid[1:]
        duplicate_nested = valid.replace('"role": "user"', '"role": "assistant", "role": "user"')
        for body in (duplicate_root, duplicate_nested):
            with self.subTest(body=body):
                self.assertEqual(self.send(body.encode())[0], 400)

    def test_refuses_short_wire_body_even_if_it_contains_the_complete_json(self):
        body = json.dumps(EXPECTED_REQUEST).encode()
        with ProbeServer(("127.0.0.1", 0), lifetime=3, handler=TextProbeHandler) as server:
            worker = threading.Thread(target=server.handle_request, daemon=True)
            worker.start()
            try:
                with socket.create_connection(server.server_address, timeout=2) as client:
                    client.sendall(
                        b"POST /completed HTTP/1.1\r\nHost: localhost\r\n"
                        b"Content-Type: application/json\r\nContent-Length: " +
                        str(len(body) + 1).encode() + b"\r\n\r\n" + body
                    )
                    client.shutdown(socket.SHUT_WR)
                    with client.makefile("rb") as wire:
                        self.assertRegex(wire.readline(), rb"^HTTP/1\.[01] 400 ")
            finally:
                worker.join(timeout=2)

    def exercise_ci_fixture(self, handler, requests):
        events = []

        class RecordingHandler(handler):
            def report(self, event_name):
                events.append(event_name)

        with ProbeServer(("127.0.0.1", 0), lifetime=2, handler=RecordingHandler) as server:
            worker = threading.Thread(target=server.run, daemon=True)
            worker.start()
            codes = []
            try:
                for method, path, body, headers in requests:
                    conn = http.client.HTTPConnection(*server.server_address, timeout=1)
                    try:
                        conn.request(method, path, body=body, headers=headers)
                        result = conn.getresponse()
                        codes.append(result.status)
                        result.read()
                    finally:
                        conn.close()
            finally:
                worker.join(timeout=3)
                self.assertFalse(worker.is_alive())
        return codes, events

    def test_isolated_ci_heartbeat_precedes_completed_frame(self):
        self.assertEqual(self.exercise_ci_fixture(CiTextProbeHandler, [
            ("GET", "/ci-ready", None, {}),
            ("POST", "/completed", json.dumps(EXPECTED_REQUEST), {"Content-Type": "application/json"}),
        ]), ([204, 200], ["ci-ready", "request-seen", "completed-frame-sent"]))

    def test_ci_heartbeat_refuses_credentials_and_post_cannot_skip_it(self):
        self.assertEqual(self.exercise_ci_fixture(CiTextProbeHandler, [
            ("GET", "/ci-ready", None, {"Cookie": "synthetic=1"}),
            ("POST", "/completed", json.dumps(EXPECTED_REQUEST), {"Content-Type": "application/json"}),
        ]), ([400, 409], ["request-seen", "request-refused"]))

    def test_regular_fixture_has_no_heartbeat(self):
        self.assertEqual(self.exercise_ci_fixture(TextProbeHandler, [
            ("GET", "/ci-ready", None, {}),
            ("POST", "/completed", json.dumps(EXPECTED_REQUEST), {"Content-Type": "application/json"}),
        ]), ([501, 200], ["request-seen", "completed-frame-sent"]))

    def observe_held_connection(self, *, close_client, server_timeout=2, peer_deadline=0.15):
        events = []

        class RecordingHeldHandler(HeldTextProbeHandler):
            def report(self, event_name):
                events.append(event_name)

        RecordingHeldHandler.peer_deadline = peer_deadline
        with ProbeServer(("127.0.0.1", 0), lifetime=3, request_timeout=server_timeout,
                         handler=RecordingHeldHandler) as server:
            worker = threading.Thread(target=server.handle_request, daemon=True)
            worker.start()
            connection = http.client.HTTPConnection(*server.server_address, timeout=1)
            response = None
            try:
                connection.request("POST", "/completed", body=json.dumps(EXPECTED_REQUEST).encode(),
                                   headers={"Content-Type": "application/json"})
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                while True:
                    line = response.fp.readline()
                    self.assertTrue(line, "fixture closed before its first complete SSE frame")
                    if line == b"\n":
                        break
                    event = json.loads(line[6:])
                    self.assertEqual(event["type"], "response.output_text.delta")
                if close_client:
                    response.close()
                    connection.close()
                worker.join(timeout=2)
                self.assertFalse(worker.is_alive())
                return events
            finally:
                if response:
                    response.close()
                connection.close()
                worker.join(timeout=2)

    def test_held_probe_reports_peer_close_after_delta(self):
        self.assertEqual(self.observe_held_connection(close_client=True, peer_deadline=1),
                         ["first-chunk", "peer-closed"])

    def test_open_client_and_server_shutdown_are_not_reported_as_peer_close(self):
        self.assertEqual(self.observe_held_connection(close_client=False),
                         ["first-chunk", "peer-close-not-observed"])
        self.assertEqual(self.observe_held_connection(close_client=False, server_timeout=0.2, peer_deadline=1),
                         ["first-chunk", "peer-close-not-observed"])

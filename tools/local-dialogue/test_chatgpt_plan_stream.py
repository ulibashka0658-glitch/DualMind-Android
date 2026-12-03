import json
import unittest

from chatgpt_plan_contract import PLAN_SCOPE, build_plan_request
from chatgpt_plan_stream import PlanStreamError, collect_plan_text


def event(kind, **fields):
    body = json.dumps(dict(type=kind, **fields), ensure_ascii=False).encode()
    return b"event: " + kind.encode() + b"\r\ndata: " + body + b"\r\n\r\n"


DONE = event("response.completed", response={"status": "completed"})


class PlanStreamTests(unittest.TestCase):
    def test_fragmented_utf8_and_crlf(self):
        wire = event("response.output_text.delta", delta="Да") + DONE
        self.assertEqual(collect_plan_text(bytes([b]) for b in wire), "Да")

    def test_incomplete_response_does_not_return_partial_text(self):
        for terminal in (b"", event("response.incomplete"), DONE[:-1]):
            with self.subTest(terminal=terminal), self.assertRaises(PlanStreamError):
                collect_plan_text([event("response.output_text.delta", delta="part") + terminal])

    def test_cancellation_does_not_consume_transport(self):
        def source():
            self.fail("source read after cancellation")
            yield b""
        with self.assertRaisesRegex(PlanStreamError, "cancelled"):
            collect_plan_text(source(), cancelled=lambda: True)

    def test_interrupted_stream(self):
        def source():
            yield event("response.output_text.delta", delta="part")
            raise OSError("closed")
        with self.assertRaisesRegex(PlanStreamError, "interrupted"):
            collect_plan_text(source())

    def test_wrong_event_or_status_is_rejected(self):
        for bad in (b'event: wrong\ndata: {"type":"response.completed"}\n\n',
                    event("response.completed", response={"status": "failed"})):
            with self.subTest(bad=bad), self.assertRaises(PlanStreamError):
                collect_plan_text([event("response.output_text.delta", delta="part") + bad])

    def test_caps_output_not_server_tokens(self):
        with self.assertRaisesRegex(PlanStreamError, "byte limit"):
            collect_plan_text([event("response.output_text.delta", delta="я" * 8193) + DONE])

    def test_scope_is_not_a_substring(self):
        for scopes in ("prefix" + PLAN_SCOPE, frozenset({PLAN_SCOPE, 1})):
            with self.subTest(scopes=scopes), self.assertRaises(PermissionError):
                build_plan_request("fixture", [("user", "test")], granted_scopes=scopes,
                                   require_server_output_cap=False)

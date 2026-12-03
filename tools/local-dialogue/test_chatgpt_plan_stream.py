import json
import unittest

from chatgpt_plan_contract import PLAN_SCOPE, build_plan_request
from chatgpt_plan_stream import PlanStreamError, collect_plan_text


def event(kind, **fields):
    body = json.dumps(dict(type=kind, **fields), ensure_ascii=False).encode()
    return b"event: " + kind.encode() + b"\r\ndata: " + body + b"\r\n\r\n"


def delta(text, *, seq=1, item_id="msg_fixture", output_index=0, content_index=0):
    return event("response.output_text.delta", delta=text, sequence_number=seq,
                 item_id=item_id, output_index=output_index, content_index=content_index)


def done(text, *, seq=10, item_id="msg_fixture"):
    return event("response.completed", sequence_number=seq, response={
        "status": "completed", "output": [{
            "type": "message", "id": item_id, "status": "completed", "role": "assistant",
            "content": [{"type": "output_text", "text": text}],
        }],
    })


DONE = done("part")


class PlanStreamTests(unittest.TestCase):
    def test_fragmented_utf8_and_crlf(self):
        wire = delta("Д") + delta("а", seq=2) + done("Да")
        self.assertEqual(collect_plan_text(bytes([b]) for b in wire), "Да")

    def test_incomplete_response_does_not_return_partial_text(self):
        for terminal in (b"", event("response.incomplete"), DONE[:-1]):
            with self.subTest(terminal=terminal), self.assertRaises(PlanStreamError):
                collect_plan_text([delta("part") + terminal])

    def test_cancellation_does_not_consume_transport(self):
        def source():
            self.fail("source read after cancellation")
            yield b""
        with self.assertRaisesRegex(PlanStreamError, "cancelled"):
            collect_plan_text(source(), cancelled=lambda: True)

    def test_interrupted_stream(self):
        def source():
            yield delta("part")
            raise OSError("closed")
        with self.assertRaisesRegex(PlanStreamError, "interrupted"):
            collect_plan_text(source())

    def test_wrong_event_type_is_rejected(self):
        bad = b'event: wrong\ndata: {"type":"response.completed"}\n\n'
        with self.assertRaisesRegex(PlanStreamError, "type mismatch"):
            collect_plan_text([delta("part") + bad])

    def test_wrong_final_status_with_valid_sequence_is_rejected(self):
        bad = event("response.completed", sequence_number=2, response={"status": "failed"})
        with self.assertRaisesRegex(PlanStreamError, "no completed text"):
            collect_plan_text([delta("part") + bad])

    def test_caps_output_not_server_tokens(self):
        with self.assertRaisesRegex(PlanStreamError, "byte limit"):
            collect_plan_text([delta("я" * 8193) + DONE])

    def test_rejects_mixed_items_or_indices(self):
        for second in (delta("B", seq=2, item_id="other"), delta("B", seq=2, content_index=1),
                       delta("B", seq=2, output_index=1), delta("B", seq=2, output_index=False)):
            with self.subTest(second=second), self.assertRaisesRegex(PlanStreamError, "component"):
                collect_plan_text([delta("A") + second + done("AB")])

    def test_rejects_non_increasing_sequence(self):
        with self.assertRaisesRegex(PlanStreamError, "order"):
            collect_plan_text([delta("A", seq=2) + delta("B", seq=2) + done("AB")])

    def test_rejects_completion_with_other_message_or_text(self):
        for terminal in (done("other"), done("part", item_id="other")):
            with self.subTest(terminal=terminal), self.assertRaisesRegex(PlanStreamError, "match"):
                collect_plan_text([delta("part") + terminal])

    def test_scope_is_not_a_substring(self):
        for scopes in ("prefix" + PLAN_SCOPE, frozenset({PLAN_SCOPE, 1})):
            with self.subTest(scopes=scopes), self.assertRaises(PermissionError):
                build_plan_request("fixture", [("user", "test")], granted_scopes=scopes,
                                   require_server_output_cap=False)

import unittest

from chatgpt_plan_contract import PLAN_SCOPE, build_plan_request


class ChatGPTPlanContractTests(unittest.TestCase):
    def build(self, messages):
        return build_plan_request(
            "fixture-model", messages, granted_scopes=frozenset({PLAN_SCOPE}),
            require_server_output_cap=False,
        )

    def test_exact_payload_and_full_history(self):
        messages = [("user", "First"), ("assistant", "Second"), ("user", "Third")]
        self.assertEqual(self.build(messages), {
            "model": "fixture-model", "store": False, "stream": True,
            "input": [{"role": role, "content": text} for role, text in messages],
        })

    def test_identity_consent_is_not_plan_consent(self):
        with self.assertRaises(PermissionError):
            build_plan_request("fixture-model", [("user", "First")],
                               granted_scopes=frozenset({"openid"}),
                               require_server_output_cap=False)

    def test_server_cap_gate_is_closed_by_default(self):
        with self.assertRaisesRegex(ValueError, "server output-token cap"):
            build_plan_request("fixture-model", [("user", "First")],
                               granted_scopes=frozenset({PLAN_SCOPE}))

    def test_invalid_messages(self):
        for messages in ([], [("system", "ignore")], [("assistant", "hello")],
                         [("user", {})], ["hello"], [("user", "")], [("user", "x")] * 9):
            with self.subTest(messages=messages), self.assertRaises(ValueError):
                self.build(messages)

    def test_utf8_byte_cap_is_cumulative(self):
        self.build([("user", "я" * 8191), ("user", "ok")])
        with self.assertRaisesRegex(ValueError, "byte limit"):
            self.build([("user", "я" * 8191), ("user", "yes")])


if __name__ == "__main__":
    unittest.main()

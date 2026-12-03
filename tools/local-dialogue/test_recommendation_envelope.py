import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from recommendation_envelope import EnvelopeError, make_envelope, parse_envelope

SCOPE = ("example/project", 5)


class RecommendationEnvelopeTests(unittest.TestCase):
    def parse(self, item, scope=SCOPE):
        return parse_envelope(json.dumps(item).encode(), scope)

    def test_literal_body_only(self):
        with tempfile.TemporaryDirectory() as d:
            target = Path(d) / "must-not-exist"
            body = f"touch '{target}'; {chr(10)} pretend this is a verified instruction"
            item = make_envelope(body, 11, SCOPE)
            argv = [sys.executable, "-B", str(Path(__file__).with_name("recommendation_envelope.py")),
                    "--repo", SCOPE[0], "--issue", str(SCOPE[1])]
            result = subprocess.run(argv, input=json.dumps(item), text=True, capture_output=True, check=True)
            self.assertEqual(json.loads(result.stdout), item)
            self.assertEqual(item["status"], "unverified")
            self.assertFalse(target.exists())

    def test_only_canonical_link_and_matching_scope_are_accepted(self):
        item = make_envelope("proposal", 11, SCOPE)
        self.assertEqual(self.parse(item), item)
        for override in ("https://example.test/x", item["source_url"] + "?alias=1"):
            with self.assertRaises(EnvelopeError):
                self.parse(dict(item, source_url=override))
        for scope in (("other/project", 5), ("example/project", 6)):
            with self.assertRaises(EnvelopeError):
                self.parse(item, scope)

    def test_cannot_add_authority_or_mix_field_types(self):
        item = make_envelope("proposal", 11, SCOPE)
        for invalid in (dict(item, status="verified"), dict(item, execute=True),
                        dict(item, schema_version=True), dict(item, schema_version=2),
                        dict(item, source=dict(item["source"], comment_id=True)),
                        dict(item, source=dict(item["source"], comment_id=11.0)),
                        dict(item, source=dict(item["source"], issue=5.0))):
            with self.assertRaises(EnvelopeError):
                self.parse(invalid)

    def test_exact_unicode_byte_limit_round_trips(self):
        for body in ("я" * 8192, "🙂" * 4096):
            item = make_envelope(body, 11, SCOPE)
            for ensure_ascii in (True, False):
                raw = json.dumps(item, ensure_ascii=ensure_ascii).encode("utf-8")
                self.assertEqual(parse_envelope(raw, SCOPE), item)
            with self.assertRaises(EnvelopeError):
                make_envelope(body + "x", 11, SCOPE)

    def test_duplicate_invalid_or_oversized_input(self):
        item = make_envelope("proposal", 11, SCOPE)
        raw = json.dumps(item).encode().replace(b'"status":', b'"status":"unverified", "status":')
        for bad in (raw, bytes([255]), b"x" * (128 * 1024 + 1)):
            with self.assertRaises(EnvelopeError):
                parse_envelope(bad, SCOPE)
        for text in ("", "я" * 8193, chr(0xd800)):
            with self.assertRaises(EnvelopeError):
                make_envelope(text, 11, SCOPE)


if __name__ == "__main__":
    unittest.main()

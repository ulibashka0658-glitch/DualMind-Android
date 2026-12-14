import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from agent_cycle_review import LOG_LIMIT, summarize


def event(label, number=1, **fields):
    return json.dumps({"event": label, "cycle": number, **fields})


class AgentCycleReviewTest(unittest.TestCase):
    def setUp(self):
        self.roles = {"builder", "reviewer"}

    def test_completed_cycle_contains_drafts_not_verified_work(self):
        result = summarize([event("cycle_start"), event("draft", agent="builder"),
                            event("verified", agent="builder"), event({}, agent="builder"), event("error", agent="reviewer"),
                            event("cycle_end")], self.roles)
        self.assertEqual((result["status"], result["drafts"], result["errors"]),
                         ("draft-cycle-finished", 1, 1))
        self.assertEqual(result["completion_evidence"], "not-available")

    def test_restart_with_same_number_does_not_inherit_results(self):
        result = summarize([event("cycle_start"), event("draft", agent="builder"), event("cycle_end"),
                            event("cycle_start"), event("draft", agent="reviewer")], self.roles)
        self.assertEqual(result["status"], "running")
        self.assertEqual(result["missing_roles"], ["builder"])

    def test_dupes_corruption_and_wrong_cycles_do_not_count_as_evidence(self):
        result = summarize([event("cycle_start", 2), event("draft", 2, agent="builder"),
                            event("draft", 2, agent="builder"), "broken line",
                            event("draft", 1, agent="reviewer"), event("cycle_end", 2)], self.roles)
        self.assertEqual(result["status"], "unknown")
        self.assertEqual(result["drafts"], 0)
        self.assertEqual(result["missing_roles"], ["reviewer"])
        self.assertEqual(result["duplicate_roles"], ["builder"])

class AgentCycleReviewCliTest(unittest.TestCase):
    def run_cli(self, log):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            tasks = root / "tasks"
            tasks.mkdir()
            (tasks / "builder.md").touch()
            events = root / "events.jsonl"
            events.write_bytes(log)
            return subprocess.run(
                [sys.executable, str(Path(__file__).with_name("agent_cycle_review.py")),
                 "--events", str(events), "--tasks", str(tasks)],
                capture_output=True, text=True, timeout=10,
            )

    def test_limit_and_one_byte_over_accept_intact_latest_cycle(self):
        new = ("\n".join([event("cycle_start", 2), event("draft", 2, agent="builder"),
                          event("cycle_end", 2)]) + "\n").encode()
        # The oversized window starts inside a multibyte character.
        pad = b'"' + "я".encode() + b"x" * (LOG_LIMIT - len(new) - 5) + b'"\n'
        self.assertEqual(len(pad + new), LOG_LIMIT)
        for log in (pad + new, pad.replace(b'x"', b'xx"', 1) + new,
                    pad.replace(b'x"', b'xxx"', 1) + new,
                    b" " * (LOG_LIMIT - 1) + b"\n" + new):
            with self.subTest(size=len(log)):
                checked = self.run_cli(log)
                self.assertEqual(checked.returncode, 0, checked.stderr)
                result = json.loads(checked.stdout)
                self.assertEqual((result["cycle"], result["drafts"]), (2, 1))
                self.assertEqual(result["completion_evidence"], "not-available")

    def test_oversized_window_rejects_unfinished_latest_cycle(self):
        tail = ("\n".join([event("cycle_start", 1), event("cycle_end", 1),
                           event("cycle_start", 2)]) + "\n").encode()
        result = self.run_cli(b"x" * LOG_LIMIT + b"\n" + tail)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")

    def test_oversized_window_rejects_missing_start(self):
        result = self.run_cli(event("cycle_start").encode() + b"\n" +
                              b"x" * LOG_LIMIT + b"\n" + event("cycle_end").encode() + b"\n")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")

    def test_requires_complete_lf_frame_at_both_sizes(self):
        tail = ("\n".join([event("cycle_start"), event("draft", agent="builder"),
                           event("cycle_end")])).encode()
        for prefix in (b"", b" " * LOG_LIMIT + b"\n"):
            with self.subTest(prefix=len(prefix)):
                partial = self.run_cli(prefix + tail)
                self.assertEqual((partial.returncode, partial.stdout), (2, ""))
                complete = self.run_cli(prefix + tail + b"\n")
                self.assertEqual(complete.returncode, 0)
                self.assertEqual(json.loads(complete.stdout)["drafts"], 1)

    def test_unicode_separators_in_json_are_not_line_breaks(self):
        draft = json.dumps({"event": "draft", "cycle": 1, "agent": "builder",
                            "text": "a\u2028b\u2029c"}, ensure_ascii=False)
        log = ("\n".join([event("cycle_start"), draft, event("cycle_end")]) + "\n").encode()
        result = self.run_cli(log)
        self.assertEqual(result.returncode, 0)
        data = json.loads(result.stdout)
        self.assertEqual((data["status"], data["drafts"]), ("draft-cycle-finished", 1))

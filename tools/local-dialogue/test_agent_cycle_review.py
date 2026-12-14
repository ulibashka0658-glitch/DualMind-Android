import json
import unittest

from agent_cycle_review import summarize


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

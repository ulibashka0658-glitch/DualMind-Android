import json
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from issue_ledger import LedgerError, claim, confirm_publication, get, initialize, mark_uncertain
from project_memory import initialize as initialize_memory


class IssueLedgerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "ledger.db"
        initialize(self.path)

    def test_pending_and_uncertain_are_not_reclaimed_after_restart(self):
        cli = [sys.executable, "-B", str(Path(__file__).with_name("issue_ledger.py")),
               "--db", str(self.path)]
        self.assertTrue(claim(self.path, 10))
        self.assertFalse(json.loads(subprocess.check_output(
            cli + ["claim", "--source-id", "10"], text=True))["claimed"])
        mark_uncertain(self.path, 10)
        state = json.loads(subprocess.check_output(
            cli + ["get", "--source-id", "10"], text=True))
        self.assertEqual(state, {"source_id": 10, "state": "uncertain", "publication_id": None})
        self.assertFalse(claim(self.path, 10))
        confirm_publication(self.path, 10, 20)
        self.assertEqual(get(self.path, 10)["publication_id"], 20)
        self.assertFalse(claim(self.path, 10))

    def test_concurrent_claim_has_one_winner(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(lambda _: claim(self.path, 12), range(2))),
                             [False, True])

    def test_confirmation_does_not_replace_a_published_id(self):
        self.assertTrue(claim(self.path, 10))
        self.assertTrue(claim(self.path, 11))
        with self.assertRaises(LedgerError):
            confirm_publication(self.path, 10, 10)
        confirm_publication(self.path, 10, 20)
        confirm_publication(self.path, 10, 20)
        for source, reply in ((10, 21), (11, 20), (12, 21)):
            with self.assertRaises(LedgerError):
                confirm_publication(self.path, source, reply)
        with self.assertRaises(LedgerError):
            mark_uncertain(self.path, 10)

    def test_rejects_notes_schema_and_invalid_ids(self):
        other = self.path.with_name("notes.db")
        initialize_memory(other)
        with self.assertRaises(LedgerError):
            claim(other, 10)
        for value in (0, True, 2 ** 63, "10"):
            with self.assertRaises(LedgerError):
                claim(self.path, value)


if __name__ == "__main__":
    unittest.main()

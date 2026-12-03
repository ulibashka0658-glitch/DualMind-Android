import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path

import issue_ledger
from issue_ledger import LedgerError

SCOPE = ("example/project", 5)
initialize = partial(issue_ledger.initialize, scope=SCOPE)
claim = partial(issue_ledger.claim, scope=SCOPE)
get = partial(issue_ledger.get, scope=SCOPE)
mark_uncertain = partial(issue_ledger.mark_uncertain, scope=SCOPE)
confirm_publication = partial(issue_ledger.confirm_publication, scope=SCOPE)
from project_memory import initialize as initialize_memory


class IssueLedgerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "ledger.db"
        initialize(self.path)

    def test_pending_and_uncertain_are_not_reclaimed_after_restart(self):
        cli = [sys.executable, "-B", str(Path(__file__).with_name("issue_ledger.py")),
               "--db", str(self.path), "--repo", SCOPE[0], "--issue", str(SCOPE[1])]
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

    def test_scope_mismatch_cannot_read_or_reserve(self):
        for scope in (("example/other", 5), ("example/project", 6)):
            with self.assertRaisesRegex(LedgerError, "another"):
                claim(self.path, 10, scope=scope)
            with self.assertRaisesRegex(LedgerError, "another"):
                get(self.path, 10, scope=scope)
        self.assertIsNone(get(self.path, 10))
        self.assertTrue(claim(self.path, 10, scope=("Example/Project", 5)))

    def test_logically_corrupt_rows_are_rejected(self):
        self.assertTrue(claim(self.path, 10))
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA ignore_check_constraints = ON")
            db.execute("UPDATE replies SET state='published' WHERE source_id=10")
        with self.assertRaises(LedgerError):
            get(self.path, 10)

    def test_writes_leave_corrupt_row_unmodified(self):
        self.assertTrue(claim(self.path, 10))
        with sqlite3.connect(self.path) as db:
            db.execute("PRAGMA ignore_check_constraints = ON")
            db.execute("UPDATE replies SET state='pending', publication_id=20 WHERE source_id=10")
        for change in (lambda: mark_uncertain(self.path, 10),
                       lambda: confirm_publication(self.path, 10, 20)):
            with self.assertRaises(LedgerError):
                change()
        with sqlite3.connect(self.path) as db:
            row = db.execute("SELECT state, publication_id FROM replies WHERE source_id=10").fetchone()
        self.assertEqual(row, ("pending", 20))

    def test_explicit_legacy_binding_preserves_confirmed_reply(self):
        self.assertTrue(claim(self.path, 10))
        confirm_publication(self.path, 10, 20)
        with sqlite3.connect(self.path) as db:
            db.execute("DROP TABLE ledger_scope")
            db.execute("PRAGMA user_version = 1")
        with self.assertRaises(LedgerError):
            get(self.path, 10)
        issue_ledger.bind_legacy(self.path, scope=SCOPE)
        self.assertEqual(get(self.path, 10)["publication_id"], 20)
        with self.assertRaises(LedgerError):
            issue_ledger.bind_legacy(self.path, scope=("example/other", 5))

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

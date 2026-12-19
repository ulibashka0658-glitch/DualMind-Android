"""Integration tests use a private temporary directory and real SQLite commits."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import queue_db


class TeamQueueTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(patch.dict(os.environ, XDG_STATE_HOME=tmp.name))
        self.path = Path(tmp.name) / "dualmind/team.sqlite3"

    def add(self, name, scope=None, priority=0, parent=None):
        queue_db.main(["add", name, "qa", "green tests", "--scope", scope or name,
                       "--priority", str(priority)] + (["--parent", parent] if parent is not None else []))

    def claim(self):
        return queue_db.main(["claim", "qa", "--lease", "30"])

    def test_restart_memory_private(self):
        def process(*args):
            return json.loads(subprocess.check_output([sys.executable, queue_db.__file__, *args]))
        process("add", "DM-1", "qa", "tests pass", "--scope", "tests")
        token = process("claim", "qa")["token"]
        process("note", "DM-1", "sample decision", "--kind", "design")
        process("finish", "DM-1", token, "done", "passed")
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.path.parent.stat().st_mode & 0o777, 0o700)
        history = process("history", "DM-1")
        self.assertEqual([e["kind"] for e in history], ["created", "running", "note:design", "done"])
        self.assertNotIn(token, str(history))
        self.assertIsNone(self.claim()["task_id"])
        with self.assertRaises(sqlite3.IntegrityError):
            self.add("DM-1")

    def test_private_location(self):
        with patch.dict(os.environ, XDG_STATE_HOME=str(queue_db.ROOT)):
            with self.assertRaises(ValueError):
                queue_db.main(["list"])
        self.path.parent.symlink_to(self.path.parent.parent, target_is_directory=True)
        with self.assertRaises(ValueError):
            queue_db.main(["list"])

    def test_parallel_cap(self):
        for i in range(6):
            self.add(str(i))
        with ThreadPoolExecutor(max_workers=6) as pool:
            jobs = list(pool.map(lambda _: self.claim()["task_id"], range(6)))
        self.assertEqual(jobs.count(None), 3)
        self.assertEqual(len(set(jobs) - {None}), 3)

    def test_parent_depth_persists_and_rejects_invalid_chains(self):
        self.add("root")
        self.add("child", parent="root")
        for parent in ("missing", "new", "child"):
            with self.subTest(parent=parent), self.assertRaises(ValueError):
                self.add("new", parent=parent)

        # Read in a different process to check persistence and rejected inserts.
        state = json.loads(subprocess.check_output([sys.executable, queue_db.__file__, "list"]))
        expected = [("root", None, 0), ("child", "root", 1)]
        for jobs in (state["tasks"], [self.claim(), self.claim()]):
            self.assertEqual([(j["task_id"], j["parent"], j["depth"]) for j in jobs], expected)

    def test_three_expired_leases_hold_capacity_until_inspected_release(self):
        for task in ("a", "b", "c", "d"):
            self.add(task)
        with patch("queue_db.time.time", return_value=100):
            self.assertEqual([self.claim()["task_id"] for _ in range(3)], ["a", "b", "c"])
        with patch("queue_db.time.time", return_value=130):
            self.assertCountEqual(queue_db.main(["recover"])["expired"], ["a", "b", "c"])
            self.assertIsNone(self.claim()["task_id"])
            evidence = "worker a stopped, partial diff inspected"
            queue_db.main(["release", "a", evidence])
            self.assertEqual(queue_db.main(["history", "a"])[-1]["detail"], evidence)
            self.assertEqual(self.claim()["task_id"], "d")
            states = {j["task_id"]: j["status"] for j in queue_db.main(["list"])["tasks"]}
            self.assertEqual(states, {"a": "blocked", "b": "expired", "c": "expired", "d": "running"})

    def test_priority_and_scope(self):
        self.add("low", "app")
        self.add("high", "./app/src", 10)
        self.add("other", "app2")
        self.assertIsNone(queue_db.main(["claim", "other"])["task_id"])
        self.assertEqual(self.claim()["task_id"], "high")
        self.assertEqual(self.claim()["task_id"], "other")
        self.assertIsNone(self.claim()["task_id"])
        with self.assertRaises(ValueError):
            self.add("invalid", "../outside")

    def test_recover_and_stop(self):
        self.add("task")
        with patch("queue_db.time.time", return_value=100):
            token = self.claim()["token"]
        with patch("queue_db.time.time", return_value=129):
            queue_db.main(["heartbeat", "task", token, "--lease", "30"])
        with patch("queue_db.time.time", return_value=130):
            self.assertEqual(queue_db.main(["recover"])["expired"], [])
            queue_db.main(["stop"])
            self.assertTrue(queue_db.main(["heartbeat", "task", token])["stopped"])
        with patch("queue_db.time.time", return_value=159):
            self.assertEqual(queue_db.main(["recover"])["expired"], ["task"])
            self.assertEqual(queue_db.main(["recover"])["expired"], [])
        queue_db.main(["release", "task", "worker terminated, diff inspected"])
        queue_db.main(["retry", "task", "resume confirmed"])
        self.assertIsNone(self.claim()["task_id"])
        queue_db.main(["resume"])
        job = self.claim()
        self.assertEqual(job["attempt"], 2)
        with self.assertRaises(ValueError):
            queue_db.main(["finish", "task", token, "done", "stale"])
        queue_db.main(["finish", "task", job["token"], "done", "verified"])

    def test_expired_keeps_scope_until_confirmed(self):
        self.add("first", "src")
        self.add("second", "src/a")
        with patch("queue_db.time.time", return_value=100):
            self.claim()
        with patch("queue_db.time.time", return_value=130):
            self.assertIsNone(self.claim()["task_id"])
        with self.assertRaises(ValueError):
            queue_db.main(["retry", "first", "premature"])
        queue_db.main(["release", "first", "process exited, diff checked"])
        self.assertEqual(self.claim()["task_id"], "second")

    def test_retry_limit(self):
        self.add("task")
        for attempt in range(1, 4):
            job = self.claim()
            self.assertEqual(job["attempt"], attempt)
            queue_db.main(["finish", "task", job["token"], "retry", "prerequisite missing"])
        self.assertIsNone(self.claim()["task_id"])
        self.assertEqual(queue_db.main(["list"])["tasks"][0]["status"], "blocked")
        with self.assertRaises(ValueError):
            queue_db.main(["retry", "task", "fourth"])


if __name__ == "__main__":
    unittest.main()

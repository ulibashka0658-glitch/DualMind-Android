import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import cycle
import queue_db as queue


HEAD = "a" * 40
PASSED = b".....\n-----\nRan 5 tests in 0.1s\n\nOK\n"


class CycleTest(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.state = Path(folder) / "dualmind"
        self.enterContext(patch.dict(os.environ, XDG_STATE_HOME=folder))
        self.snapshot = self.enterContext(patch("cycle.snapshot", return_value={"latest_comment": 1}))
        self.git = self.enterContext(patch("cycle.read", side_effect=[HEAD, "", HEAD, ""]))
        self.run = self.enterContext(patch("cycle.subprocess.run"))

    def add(self, criterion="team-unittest-v1", scope="tools/team"):
        queue.main(["add", "fixture", "local-checks", criterion, "--scope", scope])

    def command(self, output=PASSED, code=0, timeout=False):
        def execute(argv, **kwargs):
            kwargs["stdout"].write(output)
            if timeout:
                raise subprocess.TimeoutExpired(argv, 60)
            return subprocess.CompletedProcess(argv, code)
        self.run.side_effect = execute

    def outcome(self, expected):
        events = queue.main(["history", "fixture"])
        self.assertEqual(events[-1]["kind"], expected)
        return json.loads(events[-1]["detail"])

    def test_owner_stop_prevents_network_and_dispatch(self):
        queue.main(["stop"])
        self.assertFalse(cycle.cycle())
        self.snapshot.assert_not_called()
        self.run.assert_not_called()

    def test_unknown_criterion_cannot_pass_via_general_suite(self):
        self.add("team-unittest-v1 and run all phone tests")
        cycle.cycle()
        self.run.assert_not_called()
        self.assertEqual(queue.main(["list"])["tasks"][0]["status"], "blocked")

    def test_wrong_scope_cannot_run(self):
        self.add(scope="app")
        cycle.cycle()
        self.run.assert_not_called()
        self.assertEqual(queue.main(["list"])["tasks"][0]["status"], "blocked")

    def test_only_fixed_suite_and_no_duplicate(self):
        self.add()
        self.command()
        cycle.cycle()
        cycle.cycle()
        self.run.assert_called_once()
        expected = [sys.executable, "-B", "-m", "unittest", "discover", "-s", "tools/team"]
        self.assertEqual(self.run.call_args.args[0], expected)
        evidence = self.outcome("done")
        self.assertEqual(evidence["argv"], expected)
        self.assertEqual(evidence["head"], HEAD)
        self.assertEqual(evidence["exit_code"], 0)
        self.assertEqual(evidence["tests"], 5)
        self.assertEqual(evidence["criterion"], "team-unittest-v1")
        log = self.state / evidence["log"]
        self.assertEqual(log.parent, self.state)
        self.assertEqual(log.stat().st_mode & 0o777, 0o600)
        self.assertEqual(log.read_bytes(), PASSED)
        self.assertEqual(evidence["sha256"], hashlib.sha256(PASSED).hexdigest())

    def test_nonzero_even_with_success_text(self):
        self.add()
        self.command(code=7)
        cycle.cycle()
        evidence = self.outcome("blocked")
        self.assertEqual(evidence["exit_code"], 7)
        self.assertEqual(evidence["sha256"], hashlib.sha256(PASSED).hexdigest())

    def test_zero_tests(self):
        self.add()
        self.command(output=b"Ran 0 tests in 0s\n\nOK\n")
        cycle.cycle()
        self.assertEqual(self.outcome("blocked")["tests"], 0)

    def test_partial_timeout_preserves_evidence(self):
        self.add()
        self.command(output=b"partial", timeout=True)
        cycle.cycle()
        evidence = self.outcome("blocked")
        self.assertIsNone(evidence["exit_code"])
        self.assertEqual(evidence["sha256"], hashlib.sha256(b"partial").hexdigest())

    def test_head_changed(self):
        self.add()
        self.command()
        self.git.side_effect = [HEAD, "", "b" * 40, ""]
        cycle.cycle()
        self.assertEqual(self.outcome("blocked")["head_after"], "b" * 40)

    def test_dirty_suite_refused(self):
        self.add()
        self.git.side_effect = [HEAD, "?? tools/team/test_extra.py"]
        cycle.cycle()
        self.run.assert_not_called()
        self.assertEqual(queue.main(["list"])["tasks"][0]["status"], "blocked")

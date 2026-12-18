import os
import tempfile
import unittest
from unittest.mock import patch

import cycle
import queue_db as queue


class CycleTest(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, XDG_STATE_HOME=folder))

    def test_owner_stop_prevents_network_and_dispatch(self):
        queue.main(["stop"])
        with patch("cycle.snapshot") as snapshot:
            self.assertFalse(cycle.cycle())
            snapshot.assert_not_called()

    def test_only_fixed_suite_and_no_duplicate(self):
        queue.main(["add", "fixture", "local-checks", "untrusted criteria", "--scope", "tests"])
        with patch("cycle.snapshot", return_value={"latest_comment": 1}), \
                patch("cycle.subprocess.run") as run:
            cycle.cycle()
            cycle.cycle()
            run.assert_called_once()
            self.assertEqual(run.call_args.args[0][1:], ["-B", "-m", "unittest", "discover",
                                                         "-s", "tools/team"])
        self.assertEqual(queue.main(["list"])["tasks"][0]["status"], "done")

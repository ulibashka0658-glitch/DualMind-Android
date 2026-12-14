import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from agent_workflow import resolve_workflow, SKILLS


class AgentWorkflowTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.target = self.root / "skills" / "systematic-debugging" / "SKILL.md"
        self.target.parent.mkdir(parents=True)
        self.payload = b"Untrusted instruction text is never emitted or executed."
        self.target.write_bytes(self.payload)
        name, _, steps = SKILLS["debug"]
        fixture = (name, hashlib.sha256(self.payload).hexdigest(), steps)
        mock = patch.dict(SKILLS, {"debug": fixture})
        mock.start()
        self.addCleanup(mock.stop)

    def test_selects_known_verified_workflow_without_emitting_raw_text(self):
        result = resolve_workflow("debug", self.root)
        self.assertEqual(result["workflow"], "systematic-debugging")
        self.assertEqual(result["status"], "instructions-only")
        self.assertEqual(len(result["checklist"]), 3)
        self.assertNotIn(self.payload.decode(), str(result))

    def test_unknown_does_not_fall_back_to_a_different_workflow(self):
        with self.assertRaisesRegex(ValueError, "Unknown"):
            resolve_workflow("../../other", self.root)

    def test_changed_content_is_rejected(self):
        self.target.write_bytes(self.payload + b" next")
        with self.assertRaisesRegex(ValueError, "reviewed pin"):
            resolve_workflow("debug", self.root)

    def test_rejects_file_outside_the_root_even_with_matching_hash(self):
        with tempfile.TemporaryDirectory() as external:
            source = Path(external) / "SKILL.md"
            source.write_bytes(self.payload)
            self.target.unlink()
            self.target.symlink_to(source)
            with self.assertRaisesRegex(ValueError, "inside"):
                resolve_workflow("debug", self.root)

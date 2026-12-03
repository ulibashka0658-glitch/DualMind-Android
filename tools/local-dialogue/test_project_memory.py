import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from project_memory import ProjectMemoryError, add_note, initialize, read_notes


class ProjectMemoryTests(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.path = Path(d.name) / "notes %2F & #?.db"
        initialize(self.path)

    def test_persists_across_processes_with_provenance(self):
        text = "Проверка бэкапа"
        cli = [sys.executable, "-B", str(Path(__file__).with_name("project_memory.py")),
               "--db", str(self.path)]
        subprocess.run(cli + ["add", "--id", "p1", "--source", "operator",
                              "--status", "verified", "--text", text], check=True)
        record, = json.loads(subprocess.check_output(cli + ["list"], text=True))
        self.assertEqual((record["id"], record["source"], record["status"], record["text"]),
                         ("p1", "operator", "verified", text))
        self.assertEqual(record["schema_version"], 1)
        self.assertTrue(record["recorded_at"].endswith("+00:00"))
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)

    def test_duplicate_does_not_replace_note(self):
        add_note(self.path, "same", "operator", "verified", "first")
        with self.assertRaisesRegex(ProjectMemoryError, "duplicate"):
            add_note(self.path, "same", "operator", "verified", "second")
        self.assertEqual([x["text"] for x in read_notes(self.path)], ["first"])

    def test_limits_and_unverified_model_output(self):
        with self.assertRaises(ProjectMemoryError):
            add_note(self.path, "index", "operator", "verified", "я" * 513)
        with self.assertRaises(ProjectMemoryError):
            add_note(self.path, "index", "local-model", "verified", "not a fact")
        with patch("project_memory.MAX_NOTES", 1):
            add_note(self.path, "index", "local-model", "unverified", "not a fact")
            with self.assertRaisesRegex(ProjectMemoryError, "full"):
                add_note(self.path, "other", "operator", "verified", "new")
        with self.assertRaises(ProjectMemoryError):
            read_notes(self.path, 51)
        self.assertEqual(read_notes(self.path, 1)[0]["status"], "unverified")

    def test_command_like_text_is_data_and_database_is_not_overwritten(self):
        no_file = self.path.with_name("must-not-exist")
        text = f"touch '{no_file}'; DROP TABLE notes;"
        add_note(self.path, "literal", "operator", "unverified", text)
        self.assertEqual(read_notes(self.path)[0]["text"], text)
        self.assertFalse(no_file.exists())
        with self.assertRaises(FileExistsError):
            initialize(self.path)
        self.assertEqual(read_notes(self.path)[0]["text"], text)

    def test_corrupt_database_is_not_rewritten(self):
        broken = self.path.with_name("broken.db")
        broken.touch(mode=0o600)
        broken.write_bytes(b"not a database")
        with self.assertRaises(sqlite3.DatabaseError):
            read_notes(broken)
        self.assertEqual(broken.read_bytes(), b"not a database")

    def test_corrupt_rows_are_rejected_even_with_valid_schema_header(self):
        add_note(self.path, "note", "local-model", "unverified", "model text")
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE notes SET status=?", ("verified",))
        with self.assertRaisesRegex(ProjectMemoryError, "invalid stored record"):
            read_notes(self.path)

    def test_shared_directory_is_rejected_before_creation(self):
        parent = self.path.with_name("shared")
        parent.mkdir()
        parent.chmod(0o755)
        path = parent / "notes.db"
        with self.assertRaisesRegex(ProjectMemoryError, "private"):
            initialize(path)
        self.assertFalse(path.exists())

    def test_shared_permissions_and_symlinks_are_rejected(self):
        other = self.path.with_name("alias.db")
        other.symlink_to(self.path)
        with self.assertRaises(ProjectMemoryError):
            read_notes(other)
        self.path.chmod(0o644)
        with self.assertRaises(ProjectMemoryError):
            read_notes(self.path)


if __name__ == "__main__":
    unittest.main()

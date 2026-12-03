"""Opt-in local project notes. This module never executes or sends note text."""
import argparse
import json
import os
import re
import sqlite3
import stat
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

SCHEMA_VERSION = 1
APPLICATION_ID = 0x444D4D31
MAX_NOTES = 1000
MAX_TEXT_BYTES = 1024
MAX_LIST = 50
SOURCES = ("operator", "local-model")
STATUSES = ("verified", "unverified")


class ProjectMemoryError(ValueError):
    """Invalid note, inaccessible store, or incompatible database."""


def database_path(path):
    path = Path(path).expanduser().absolute()
    parent = path.parent.lstat()
    if (not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.getuid()
            or parent.st_mode & 0o077):
        raise ProjectMemoryError("store directory must be private and operator-owned")
    return path


def connect_private(path, mode):
    path = database_path(path)
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
            or info.st_mode & 0o077):
        raise ProjectMemoryError("store must be a private regular file")
    db = sqlite3.connect(f"{path.as_uri()}?mode={mode}", uri=True, timeout=2)
    db.row_factory = sqlite3.Row
    return db


def _check_schema(db):
    app = db.execute("PRAGMA application_id").fetchone()[0]
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if (app, version) != (APPLICATION_ID, SCHEMA_VERSION):
        raise ProjectMemoryError("unrecognized memory store or schema version")


def initialize(path):
    path = database_path(path)
    path.touch(mode=0o600, exist_ok=False)
    with closing(connect_private(path, "rw")) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""
            CREATE TABLE notes (
                id TEXT NOT NULL PRIMARY KEY, source TEXT NOT NULL,
                recorded_at TEXT NOT NULL, status TEXT NOT NULL,
                text TEXT NOT NULL
            )
        """)
        db.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")


def _validate_note(note_id, source, status, text):
    if not isinstance(note_id, str) or re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", note_id) is None:
        raise ProjectMemoryError("invalid note ID")
    if source not in SOURCES or status not in STATUSES:
        raise ProjectMemoryError("invalid note source or status")
    if source == "local-model" and status != "unverified":
        raise ProjectMemoryError("model output cannot be recorded as verified")
    if (not isinstance(text, str) or not text.strip()
            or len(text.encode("utf-8")) > MAX_TEXT_BYTES):
        raise ProjectMemoryError("note must be nonempty and at most 1024 UTF-8 bytes")

def add_note(path, note_id, source, status, text):
    _validate_note(note_id, source, status, text)
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with closing(connect_private(path, "rw")) as db, db:
        _check_schema(db)
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT COUNT(*) FROM notes").fetchone()[0] >= MAX_NOTES:
            raise ProjectMemoryError("memory store is full")
        try:
            db.execute("INSERT INTO notes VALUES (?, ?, ?, ?, ?)",
                       (note_id, source, stamp, status, text))
        except sqlite3.IntegrityError as exc:
            raise ProjectMemoryError("duplicate note ID") from exc


def read_notes(path, limit=20):
    if type(limit) is not int or not 1 <= limit <= MAX_LIST:
        raise ProjectMemoryError("read limit must be 1..50")
    with closing(connect_private(path, "ro")) as db:
        _check_schema(db)
        rows = db.execute(
            "SELECT id, source, recorded_at, status, text FROM notes ORDER BY rowid DESC LIMIT ?",
            (limit,),
        ).fetchall()
    notes = []
    for row in rows:
        try:
            _validate_note(row["id"], row["source"], row["status"], row["text"])
            stamp = datetime.fromisoformat(row["recorded_at"])
            if stamp.utcoffset() != timezone.utc.utcoffset(None):
                raise ValueError("not UTC")
        except (ValueError, TypeError) as exc:
            raise ProjectMemoryError("invalid stored record") from exc
        notes.append(dict(row, schema_version=SCHEMA_VERSION))
    return notes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True)
    ops = parser.add_subparsers(dest="operation", required=True)
    ops.add_parser("init")
    add = ops.add_parser("add")
    add.add_argument("--id", required=True)
    add.add_argument("--source", choices=SOURCES, required=True)
    add.add_argument("--status", choices=STATUSES, required=True)
    add.add_argument("--text", required=True)
    show = ops.add_parser("list")
    show.add_argument("--limit", type=int, default=20)
    a = parser.parse_args()
    try:
        if a.operation == "init":
            initialize(a.db)
        elif a.operation == "add":
            add_note(a.db, a.id, a.source, a.status, a.text)
        else:
            print(json.dumps(read_notes(a.db, a.limit), ensure_ascii=False))
    except (ProjectMemoryError, OSError, sqlite3.Error) as exc:
        parser.exit(1, f"memory operation failed: {type(exc).__name__}\n")


if __name__ == "__main__":
    main()

"""Offline state for GitHub replies. No GitHub writes, identity trust or body storage."""
import argparse
import json
import sqlite3
from contextlib import closing

from project_memory import ProjectMemoryError, connect_private, database_path

APP_ID = 0x444D4931
SCHEMA_VERSION = 1
MAX_COMMENT_ID = 2 ** 63 - 1


class LedgerError(ValueError):
    """Invalid ID or inconsistent publication state."""


def _check(db):
    app = db.execute("PRAGMA application_id").fetchone()[0]
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if (app, version) != (APP_ID, SCHEMA_VERSION):
        raise LedgerError("unrecognized issue ledger")


def _comment_id(value):
    if type(value) is not int or not 1 <= value <= MAX_COMMENT_ID:
        raise LedgerError("invalid comment ID")
    return value


def initialize(path):
    path = database_path(path)
    path.touch(mode=0o600, exist_ok=False)
    with closing(connect_private(path, "rw")) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""
            CREATE TABLE replies (
                source_id INTEGER PRIMARY KEY,
                state TEXT NOT NULL CHECK(state IN ('pending', 'uncertain', 'published')),
                publication_id INTEGER UNIQUE,
                CHECK (
                    (state = 'published' AND publication_id IS NOT NULL AND publication_id != source_id)
                    OR (state IN ('pending', 'uncertain') AND publication_id IS NULL)
                )
            )
        """)
        db.execute(f"PRAGMA application_id = {APP_ID}")
        db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")


def claim(path, source_id):
    """Return true only for the initial reservation, never when reopening it."""
    source_id = _comment_id(source_id)
    with closing(connect_private(path, "rw")) as db, db:
        _check(db)
        changed = db.execute(
            "INSERT INTO replies VALUES (?, 'pending', NULL) ON CONFLICT(source_id) DO NOTHING",
            (source_id,),
        )
        return changed.rowcount == 1


def get(path, source_id):
    source_id = _comment_id(source_id)
    with closing(connect_private(path, "ro")) as db:
        _check(db)
        row = db.execute("SELECT * FROM replies WHERE source_id=?", (source_id,)).fetchone()
        return dict(row) if row is not None else None


def mark_uncertain(path, source_id):
    source_id = _comment_id(source_id)
    with closing(connect_private(path, "rw")) as db, db:
        _check(db)
        changed = db.execute(
            "UPDATE replies SET state='uncertain' WHERE source_id=? AND state IN ('pending','uncertain')",
            (source_id,),
        )
        if changed.rowcount != 1:
            raise LedgerError("source is missing or already published")


def confirm_publication(path, source_id, publication_id):
    """Record an ID only after the caller has verified the actual GitHub reply."""
    source_id = _comment_id(source_id)
    publication_id = _comment_id(publication_id)
    if source_id == publication_id:
        raise LedgerError("source ID and reply ID must differ")
    with closing(connect_private(path, "rw")) as db, db:
        _check(db)
        try:
            changed = db.execute(
                """UPDATE replies SET state='published', publication_id=?
                   WHERE source_id=? AND (publication_id IS NULL OR publication_id=?)""",
                (publication_id, source_id, publication_id),
            )
        except sqlite3.IntegrityError as exc:
            raise LedgerError("reply ID is already recorded for another source") from exc
        if changed.rowcount != 1:
            raise LedgerError("source is missing or has a different reply")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, help="dedicated private DB for one issue")
    ops = parser.add_subparsers(dest="operation", required=True)
    ops.add_parser("init")
    for action in ("claim", "get", "uncertain", "confirm"):
        cmd = ops.add_parser(action)
        cmd.add_argument("--source-id", required=True, type=int)
        if action == "confirm":
            cmd.add_argument("--publication-id", required=True, type=int)
    args = parser.parse_args()
    try:
        if args.operation == "init":
            initialize(args.db)
        elif args.operation == "claim":
            print(json.dumps({"claimed": claim(args.db, args.source_id)}))
        elif args.operation == "get":
            print(json.dumps(get(args.db, args.source_id)))
        elif args.operation == "uncertain":
            mark_uncertain(args.db, args.source_id)
        else:
            confirm_publication(args.db, args.source_id, args.publication_id)
    except (LedgerError, ProjectMemoryError, OSError, sqlite3.Error) as exc:
        parser.exit(1, f"ledger operation failed: {type(exc).__name__}\n")


if __name__ == "__main__":
    main()

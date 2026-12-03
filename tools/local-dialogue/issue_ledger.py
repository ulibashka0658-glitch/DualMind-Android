"""Offline state for GitHub replies. No GitHub writes, identity trust or body storage."""
import argparse
import json
import re
import sqlite3
from contextlib import closing

from project_memory import ProjectMemoryError, connect_private, database_path

APP_ID = 0x444D4931
SCHEMA_VERSION = 2
MAX_COMMENT_ID = 2 ** 63 - 1


class LedgerError(ValueError):
    """Invalid ID or inconsistent publication state."""


def _identity(db):
    app = db.execute("PRAGMA application_id").fetchone()[0]
    version = db.execute("PRAGMA user_version").fetchone()[0]
    return app, version


def _validate_scope(scope):
    if not isinstance(scope, tuple) or len(scope) != 2:
        raise LedgerError("expected repository and issue")
    repository, issue = scope
    if not isinstance(repository, str) or not re.fullmatch(
            r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}", repository):
        raise LedgerError("invalid GitHub repository")
    if repository.split("/")[1] in (".", ".."):
        raise LedgerError("invalid GitHub repository")
    return repository.lower(), _comment_id(issue)


def _check(db, scope):
    expected = _validate_scope(scope)
    if _identity(db) != (APP_ID, SCHEMA_VERSION):
        raise LedgerError("unrecognized issue ledger or scope not bound")
    actual = db.execute("SELECT repository, issue FROM ledger_scope WHERE singleton=1").fetchone()
    if actual is None or tuple(actual) != expected:
        raise LedgerError("ledger is bound to another repository or issue")


def _bind(db, scope):
    repository, issue = _validate_scope(scope)
    db.execute("""
        CREATE TABLE ledger_scope (
            singleton INTEGER NOT NULL PRIMARY KEY CHECK(singleton=1),
            repository TEXT NOT NULL, issue INTEGER NOT NULL CHECK(issue>0)
        )
    """)
    db.execute("INSERT INTO ledger_scope VALUES (1, ?, ?)", (repository, issue))
    db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")


def _validated_row(row):
    source = _comment_id(row["source_id"])
    state = row["state"]
    reply = row["publication_id"]
    if state == "published":
        if _comment_id(reply) == source:
            raise LedgerError("inconsistent published reply")
    elif state not in ("pending", "uncertain") or reply is not None:
        raise LedgerError("invalid stored reply state")
    return dict(row)


def _comment_id(value):
    if type(value) is not int or not 1 <= value <= MAX_COMMENT_ID:
        raise LedgerError("invalid comment ID")
    return value


def initialize(path, *, scope):
    scope = _validate_scope(scope)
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
        _bind(db, scope)


def bind_legacy(path, *, scope):
    """Explicit one-time scope binding for a known single-issue v1 database."""
    scope = _validate_scope(scope)
    with closing(connect_private(path, "rw")) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if _identity(db) != (APP_ID, 1):
            raise LedgerError("legacy scope binding requires a v1 ledger")
        for record in db.execute("SELECT * FROM replies"):
            _validated_row(record)
        _bind(db, scope)


def claim(path, source_id, *, scope):
    """Return true only for the initial reservation, never when reopening it."""
    source_id = _comment_id(source_id)
    with closing(connect_private(path, "rw")) as db, db:
        _check(db, scope)
        changed = db.execute(
            "INSERT INTO replies VALUES (?, 'pending', NULL) ON CONFLICT(source_id) DO NOTHING",
            (source_id,),
        )
        return changed.rowcount == 1


def get(path, source_id, *, scope):
    source_id = _comment_id(source_id)
    with closing(connect_private(path, "ro")) as db:
        _check(db, scope)
        row = db.execute("SELECT * FROM replies WHERE source_id=?", (source_id,)).fetchone()
        return _validated_row(row) if row is not None else None


def _lock_valid_source(db, source_id, scope):
    db.execute("BEGIN IMMEDIATE")
    _check(db, scope)
    row = db.execute("SELECT * FROM replies WHERE source_id=?", (source_id,)).fetchone()
    if row is None:
        raise LedgerError("source is missing")
    _validated_row(row)


def mark_uncertain(path, source_id, *, scope):
    source_id = _comment_id(source_id)
    with closing(connect_private(path, "rw")) as db, db:
        _lock_valid_source(db, source_id, scope)
        changed = db.execute(
            "UPDATE replies SET state='uncertain' WHERE source_id=? AND state IN ('pending','uncertain')",
            (source_id,),
        )
        if changed.rowcount != 1:
            raise LedgerError("source is missing or already published")


def confirm_publication(path, source_id, publication_id, *, scope):
    """Record an ID only after the caller has verified the actual GitHub reply."""
    source_id = _comment_id(source_id)
    publication_id = _comment_id(publication_id)
    if source_id == publication_id:
        raise LedgerError("source ID and reply ID must differ")
    with closing(connect_private(path, "rw")) as db, db:
        _lock_valid_source(db, source_id, scope)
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
    parser.add_argument("--repo", required=True, help="GitHub owner/repository")
    parser.add_argument("--issue", required=True, type=int)
    ops = parser.add_subparsers(dest="operation", required=True)
    ops.add_parser("init")
    ops.add_parser("bind-legacy")
    for action in ("claim", "get", "uncertain", "confirm"):
        cmd = ops.add_parser(action)
        cmd.add_argument("--source-id", required=True, type=int)
        if action == "confirm":
            cmd.add_argument("--publication-id", required=True, type=int)
    args = parser.parse_args()
    scope = (args.repo, args.issue)
    try:
        if args.operation == "init":
            initialize(args.db, scope=scope)
        elif args.operation == "bind-legacy":
            bind_legacy(args.db, scope=scope)
        elif args.operation == "claim":
            print(json.dumps({"claimed": claim(args.db, args.source_id, scope=scope)}))
        elif args.operation == "get":
            print(json.dumps(get(args.db, args.source_id, scope=scope)))
        elif args.operation == "uncertain":
            mark_uncertain(args.db, args.source_id, scope=scope)
        else:
            confirm_publication(args.db, args.source_id, args.publication_id, scope=scope)
    except (LedgerError, ProjectMemoryError, OSError, sqlite3.Error) as exc:
        parser.exit(1, f"ledger operation failed: {type(exc).__name__}\n")


if __name__ == "__main__":
    main()

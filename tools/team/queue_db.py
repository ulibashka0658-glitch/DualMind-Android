"""Private DualMind task ledger. Dispatch stays with Codex, never a shell hook."""
import argparse
import json
import os
from pathlib import Path
import secrets
import sqlite3
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks(
 task_id TEXT PRIMARY KEY, executor TEXT NOT NULL, criteria TEXT NOT NULL,
 priority INTEGER NOT NULL, scope TEXT NOT NULL, status TEXT DEFAULT 'queued',
 attempts INTEGER DEFAULT 0, token TEXT, expires INTEGER);
CREATE TABLE IF NOT EXISTS task_parents(
 task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(task_id),
 parent TEXT NOT NULL REFERENCES tasks(task_id) CHECK(parent <> task_id));
CREATE TABLE IF NOT EXISTS events(
 id INTEGER PRIMARY KEY, task_id TEXT REFERENCES tasks, at INTEGER,
 attempt INTEGER, kind TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS control(stopped INTEGER NOT NULL);
INSERT INTO control SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM control);
"""
ROOT = Path(__file__).resolve().parents[2]


def connect():
    state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state")
    folder = state.resolve() / "dualmind"
    if folder.is_symlink():
        raise ValueError("Refusing state directory symlink")
    if not state.is_absolute() or folder.is_relative_to(ROOT):
        raise ValueError("Choose an absolute state directory outside the checkout")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    folder.chmod(0o700)
    path = folder / "team.sqlite3"
    if path.is_symlink():
        raise ValueError("Refusing database symlink")
    path.touch(mode=0o600, exist_ok=True)
    path.chmod(0o600)
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript(SCHEMA)
    return db


def scope(paths):
    result = set()
    for name in paths:
        path = (ROOT / name).resolve()
        if not path.is_relative_to(ROOT) or Path(name).is_absolute():
            raise ValueError("Scope must be a relative path inside the checkout")
        result.add(str(path.relative_to(ROOT)))
    return sorted(result)


def overlap(a, b):
    return any(Path(x).is_relative_to(y) or Path(y).is_relative_to(x)
               for x in a for y in b)


def nonempty(value):
    if not value.strip():
        raise argparse.ArgumentTypeError("Expected non-empty input")
    return value


def parse(argv=None):
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="action", required=True)
    for action in ("list", "stop", "resume", "recover", "history", "add",
                   "claim", "heartbeat", "finish", "note", "retry", "release"):
        p = commands.add_parser(action)
        if action in ("history", "add", "heartbeat", "finish", "note", "retry", "release"):
            p.add_argument("task_id", type=nonempty)
        if action in ("claim", "add"):
            p.add_argument("executor", type=nonempty)
        if action == "add":
            p.add_argument("criteria", type=nonempty)
            p.add_argument("--scope", action="append", required=True)
            p.add_argument("--priority", type=int, default=0)
            p.add_argument("--parent", type=nonempty)
        if action in ("claim", "heartbeat"):
            p.add_argument("--lease", type=int, default=300)
        if action in ("finish", "heartbeat"):
            p.add_argument("token")
        if action == "finish":
            p.add_argument("result", choices=("done", "retry", "blocked"))
        if action in ("note", "finish", "retry", "release"):
            p.add_argument("detail", type=nonempty)
        if action == "note":
            p.add_argument("--kind", default="note", type=nonempty)
    return cli.parse_args(argv)


def execute(db, args):
    """Call inside a connection context. Serialize scope checks with lease grants."""
    db.execute("BEGIN IMMEDIATE")
    now = int(time.time())
    action = args.action
    tid = getattr(args, "task_id", None)

    def log(task_id, kind, detail):
        db.execute("""INSERT INTO events(task_id,at,attempt,kind,detail)
            SELECT task_id,?,attempts,?,? FROM tasks WHERE task_id=?""",
                   (now, kind, detail, task_id))

    def status(task_id, value, detail):
        db.execute("UPDATE tasks SET status=?,token=NULL,expires=NULL WHERE task_id=?",
                   (value, task_id))
        log(task_id, value, detail)
        return {"task_id": task_id, "status": value}

    if action in ("stop", "resume"):
        db.execute("UPDATE control SET stopped=?", (int(action == "stop"),))
    stopped = bool(db.execute("SELECT stopped FROM control").fetchone()[0])
    if action in ("stop", "resume"):
        return {"stopped": stopped}
    if action == "list":
        tasks = db.execute("""SELECT task_id,executor,criteria,priority,scope,status,
            attempts,expires,parent,parent IS NOT NULL AS depth
            FROM tasks LEFT JOIN task_parents USING(task_id)
            ORDER BY priority DESC,tasks.rowid""")
        return {"stopped": stopped,
                "tasks": [dict(row, scope=json.loads(row["scope"])) for row in tasks]}
    if action == "add":
        if args.parent is not None:
            if tid == args.parent:
                raise ValueError("A task cannot be its own parent")
            parent = db.execute("""SELECT parent FROM tasks LEFT JOIN task_parents
                USING(task_id) WHERE task_id=?""", (args.parent,)).fetchone()
            if parent is None:
                raise ValueError("Unknown parent task")
            if parent["parent"] is not None:
                raise ValueError("Maximum task depth is one")
        db.execute("""INSERT INTO tasks(task_id,executor,criteria,priority,scope)
            VALUES(?,?,?,?,?)""", (tid, args.executor, args.criteria, args.priority,
                                    json.dumps(scope(args.scope))))
        if args.parent is not None:
            db.execute("INSERT INTO task_parents(task_id,parent) VALUES(?,?)", (tid, args.parent))
        log(tid, "created", args.criteria)
        return {"task_id": tid, "status": "queued"}
    if action in ("recover", "claim"):
        expired = db.execute("SELECT task_id FROM tasks WHERE status='running' AND expires<=?",
                             (now,)).fetchall()
        for row in expired:
            status(row[0], "expired", "Expired lease: inspect partial work before retry")
        if action == "recover":
            return {"expired": [row[0] for row in expired]}
    if action in ("claim", "heartbeat") and not 1 <= args.lease <= 3600:
        raise ValueError("Lease must be between 1 and 3600 seconds")
    if action == "claim":
        active = db.execute("SELECT scope FROM tasks WHERE status IN ('running','expired')").fetchall()
        if stopped or len(active) >= 3:
            return {"task_id": None, "stopped": stopped}
        candidates = db.execute("""SELECT tasks.*,parent,parent IS NOT NULL AS depth
            FROM tasks LEFT JOIN task_parents USING(task_id) WHERE status='queued'
            AND executor=? AND attempts<3 ORDER BY priority DESC,tasks.rowid""", (args.executor,))
        for row in candidates:
            paths = json.loads(row["scope"])
            if any(overlap(paths, json.loads(other[0])) for other in active):
                continue
            token = secrets.token_hex(16)
            tid = row["task_id"]
            db.execute("""UPDATE tasks SET status='running',attempts=attempts+1,
                token=?,expires=? WHERE task_id=?""", (token, now + args.lease, tid))
            log(tid, "running", args.executor)
            return {"task_id": tid, "token": token, "criteria": row["criteria"],
                    "parent": row["parent"], "depth": row["depth"],
                    "scope": paths, "attempt": row["attempts"] + 1, "expires": now + args.lease}
        return {"task_id": None}

    row = db.execute("SELECT * FROM tasks WHERE task_id=?", (tid,)).fetchone()
    if not row:
        raise ValueError("Unknown task")
    if action == "history":
        return [dict(e) for e in db.execute("SELECT * FROM events WHERE task_id=? ORDER BY id", (tid,))]
    if action == "note":
        log(tid, "note:" + args.kind, args.detail)
        return {"task_id": tid, "saved": True}
    if action == "release":
        if row["status"] != "expired":
            raise ValueError("Only expired leases may be released")
        return status(tid, "blocked", args.detail)
    if action == "retry":
        if row["status"] != "blocked" or row["attempts"] >= 3:
            raise ValueError("Retry requires a blocked task with attempts remaining")
        return status(tid, "queued", args.detail)
    if row["status"] != "running" or row["expires"] <= now or row["token"] != args.token:
        raise ValueError("Invalid or expired lease")
    if action == "heartbeat":
        if stopped:
            return {"stopped": True}
        db.execute("UPDATE tasks SET expires=? WHERE task_id=?", (now + args.lease, tid))
        return {"stopped": False, "expires": now + args.lease}
    result = args.result
    if result == "retry":
        result = "queued" if row["attempts"] < 3 else "blocked"
    return status(tid, result, args.detail)


def main(argv=None):
    args = parse(argv)
    db = connect()
    try:
        with db:
            return execute(db, args)
    finally:
        db.close()


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except (ValueError, sqlite3.Error, OSError) as exc:
        raise SystemExit(str(exc))

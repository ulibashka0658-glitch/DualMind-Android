"""One bounded external cycle. Only fixed local checks can run unattended."""
import argparse
from contextlib import closing
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import sys
import time

import queue_db as queue

REPO = "ulibashka0658-glitch/DualMind-Android"
ISSUE = f"repos/{REPO}/issues/5"
ROOT = Path(__file__).resolve().parents[2]


def read(*cmd):
    return subprocess.run(cmd, cwd=ROOT, timeout=30, check=True, stdout=subprocess.PIPE,
                          text=True).stdout.strip()


def snapshot():
    sha = read("git", "ls-remote", "--exit-code", f"https://github.com/{REPO}.git",
               "refs/heads/maid-base").split()[0]
    count = int(read("gh", "api", ISSUE, "--jq", ".comments"))
    page = max(1, (count + 99) // 100)
    latest = read("gh", "api", f"{ISSUE}/comments?per_page=100&page={page}",
                  "--jq", ".[-1].id // 0")
    return {"base": sha, "latest_comment": int(latest), "count": count}


CHECKS = {
    "team-unittest-v1": [sys.executable, "-B", "-m", "unittest", "discover", "-s", "tools/team"],
}


def run_check(job):
    argv = CHECKS.get(job["criteria"])
    if argv is None or job["scope"] != ["tools/team"]:
        return "blocked", "Unsupported local-checks criterion or scope"

    evidence = {"criterion": job["criteria"], "argv": argv, "exit_code": None}

    def blocked(reason):
        return "blocked", json.dumps(dict(evidence, reason=reason))

    def dirty():
        return read("git", "status", "--porcelain", "--untracked-files=all", "--", "tools/team")

    try:
        evidence["head"] = read("git", "rev-parse", "--verify", "HEAD^{commit}")
        if dirty():
            return blocked("Uncommitted team files")
        # Use the same private state directory validated by queue_db.connect.
        with closing(queue.connect()) as db:
            folder = Path(db.execute("PRAGMA database_list").fetchone()["file"]).parent
        with tempfile.NamedTemporaryFile(dir=folder, prefix="suite-", suffix=".log",
                                         delete=False) as log:
            evidence["log"] = Path(log.name).name
            try:
                result = subprocess.run(argv, cwd=ROOT, timeout=60, stdout=log,
                                        stderr=subprocess.STDOUT)
                evidence["exit_code"] = result.returncode
            finally:
                log.flush()
                log.seek(0)
                evidence["sha256"] = hashlib.file_digest(log, "sha256").hexdigest()
            size = log.seek(0, 2)
            log.seek(max(0, size - 1024))
            summary = re.search(rb"(?m)^Ran (\d+) tests? in [0-9.]+s\n\nOK\s*\Z", log.read())
        evidence["tests"] = int(summary[1]) if summary else 0
        evidence["head_after"] = read("git", "rev-parse", "--verify", "HEAD^{commit}")
        if dirty() or evidence["head"] != evidence["head_after"]:
            return blocked("Checkout changed during verification")
        if result.returncode or not evidence["tests"]:
            return blocked("Expected exit 0 and a non-empty passing unittest summary")
        return "done", json.dumps(evidence)
    except (subprocess.SubprocessError, OSError) as exc:
        return blocked(type(exc).__name__)


def cycle():
    if queue.main(["list"])["stopped"]:
        return False
    result = queue.main(["recover"])
    try:
        result.update(snapshot())
    except (subprocess.SubprocessError, OSError, ValueError, IndexError) as error:
        result["sync_error"] = type(error).__name__
    # The worker never interpolates issue data, criteria or task IDs into commands.
    while True:
        job = queue.main(["claim", "local-checks", "--lease", "240"])
        if not job["task_id"]:
            break
        tid, token = job["task_id"], job["token"]
        outcome = run_check(job)
        queue.main(["finish", tid, token, *outcome])
    state = queue.main(["list"])
    result["observed_at"] = int(time.time())
    result["pending"] = [t["task_id"] for t in state["tasks"] if t["status"] != "done"]
    db = queue.connect()
    with db:
        db.execute("CREATE TABLE IF NOT EXISTS observation (id INTEGER PRIMARY KEY, summary TEXT)")
        db.execute("INSERT OR REPLACE INTO observation VALUES (1,?)", (json.dumps(result),))
    db.close()
    print(json.dumps(result), flush=True)
    return not state["stopped"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cycles", type=int, default=1, choices=range(1, 25))
    parser.add_argument("--interval", type=int, default=3600)
    args = parser.parse_args()
    if args.interval < 30:
        parser.error("minimum interval 30 seconds")
    for number in range(args.cycles):
        if number:
            for _ in range(args.interval):
                time.sleep(1)
                if queue.main(["list"])["stopped"]:
                    sys.exit(0)
        if not cycle():
            break

"""One bounded external cycle. Only fixed local checks can run unattended."""
import argparse
import json
from pathlib import Path
import subprocess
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
        job = queue.main(["claim", "local-checks", "--lease", "120"])
        if not job["task_id"]:
            break
        tid, token = job["task_id"], job["token"]
        try:
            subprocess.run([sys.executable, "-B", "-m", "unittest", "discover",
                            "-s", "tools/team"], cwd=ROOT, timeout=60, check=True)
            outcome = ["done", "Local queue regression suite passed"]
        except (subprocess.SubprocessError, OSError) as exc:
            outcome = ["blocked", f"{type(exc).__name__}: inspect local test output before retry"]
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

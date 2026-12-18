"""Offline Codex discovery check. Does not start a model turn or change trust."""
import json
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import os
import tomllib

ROOT = Path(__file__).resolve().parents[2]


def verify():
    roles = ROOT / ".codex/agents"
    names = {p.stem for p in roles.glob("*.toml")}
    required = set("supervisor architect android_developer qa_engineer debugger researcher devops "
                   "security optimizer tool_builder memory_manager agent_builder".split())
    if not required <= names:
        raise ValueError(f"Missing roles: {required - names}")
    for path in roles.glob("*.toml"):
        role = tomllib.loads(path.read_text())
        if role["name"] != path.stem or not all(role[k].strip() for k in
                                                ("description", "developer_instructions")):
            raise ValueError(path.name)
    expected = {p.parent.name for p in (ROOT / ".agents/skills").glob("*/SKILL.md")}
    with tempfile.TemporaryDirectory() as home:
        # Only the reviewed team files, no credentials or other project hooks.
        shutil.copy(ROOT / ".codex/config.toml", home)
        shutil.copytree(roles, Path(home) / "agents")
        calls = [
            ("initialize", {"clientInfo": {"name": "team-check", "version": "2"}}),
            ("skills/list", {"cwds": [str(ROOT)], "forceReload": True}),
            ("config/read", {"cwd": str(ROOT)}),
        ]
        replies = {}
        with subprocess.Popen(["codex", "app-server"], cwd=ROOT, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              env=dict(os.environ, CODEX_HOME=home), text=True) as server:
            def timed_out(*_):
                raise TimeoutError("Codex discovery timed out")
            old = signal.signal(signal.SIGALRM, timed_out)
            signal.alarm(20)
            try:
                for i, (method, params) in enumerate(calls, 1):
                    request = dict(id=i, method=method, params=params)
                    print(json.dumps(request), file=server.stdin, flush=True)
                    for line in server.stdout:
                        response = json.loads(line)
                        if response.get("id") == i:
                            if "error" in response:
                                raise RuntimeError(f"{method} failed")
                            replies[i] = response["result"]
                            break
                    else:
                        raise RuntimeError("Unexpected EOF")
            finally:
                signal.alarm(0)
                signal.signal(signal.SIGALRM, old)
                server.terminate()
                try:
                    server.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    server.kill()
        agents = replies[3]["config"]["agents"]
        if (agents["enabled"], agents["max_concurrent_threads_per_session"],
                agents["max_depth"]) != (True, 3, 1):
            raise ValueError("Unexpected dispatch limits")
        found = {s["name"] for s in replies[2]["data"][0]["skills"] if s["enabled"]
                 and Path(s["path"]).is_relative_to(ROOT / ".agents/skills")}
        if len(expected) < 13 or found != expected:
            raise ValueError(f"Discovery mismatch: {found ^ expected}")
        print(f"PASS {len(names)} role TOMLs, {len(found)} enabled skills, isolated limits 3/1")


if __name__ == "__main__":
    verify()

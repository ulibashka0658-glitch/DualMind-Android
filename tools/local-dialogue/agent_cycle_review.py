"""Review local supervisor evidence without running agents or trusting their text."""
import argparse
import json
import os
from pathlib import Path
import re


LOG_LIMIT = 1024 * 1024
ROLE = re.compile(r"[a-z0-9][a-z0-9-]{0,95}")


def summarize(lines: list[str], expected: set[str]) -> dict:
    cycle = None
    ended = False
    states: dict[str, str] = {}
    duplicate: set[str] = set()
    corrupted = False
    for line in lines:
        try:
            event = json.loads(line)
        except (ValueError, RecursionError):
            corrupted = True
            continue
        if not isinstance(event, dict):
            corrupted = True
            continue
        label = event.get("event")
        number = event.get("cycle")
        if type(number) is not int or number < 1:
            continue
        if label == "cycle_start":
            cycle, ended, states, duplicate, corrupted = number, False, {}, set(), False
        elif number == cycle and not ended:
            if label == "cycle_end":
                ended = True
            elif label in ("draft", "error"):
                role = event.get("agent")
                if isinstance(role, str) and role in expected:
                    if role in states:
                        duplicate.add(role)
                    states[role] = label
    clean_drafts = {role for role, status in states.items() if status == "draft"} - duplicate
    quality = ("unknown" if cycle is None or corrupted or duplicate else
               "draft-cycle-finished" if ended else "running")
    return {"cycle": cycle, "status": quality, "expected_roles": len(expected),
            "drafts": len(clean_drafts), "errors": sum(v == "error" for v in states.values()),
            "missing_roles": sorted(expected - set(states)), "duplicate_roles": sorted(duplicate),
            "completion_evidence": "not-available"}


def review_file(path: Path, roles: set[str]) -> dict:
    with path.open("rb") as stream:
        size = os.fstat(stream.fileno()).st_size
        start = max(0, size - LOG_LIMIT)
        stream.seek(max(0, start - 1))
        previous = stream.read(1) if start else b""
        raw = stream.read(min(size, LOG_LIMIT))
    if start:
        # A long-lived writer can append during review. Read only the
        # captured window, and never interpret a clipped record.
        if previous != b"\n":
            _, separator, raw = raw.partition(b"\n")
            if not separator:
                raise ValueError("No complete record in review window")
    if raw and not raw.endswith(b"\n"):
        raise ValueError("Incomplete trailing record")
    lines = raw[:-1].decode("utf-8").split("\n") if raw else []
    result = summarize(lines, roles)
    if start and result["status"] != "draft-cycle-finished":
        raise ValueError("No intact latest cycle in review window")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--events", type=Path, required=True)
    parser.add_argument("--tasks", type=Path, required=True)
    args = parser.parse_args()
    try:
        roles = {p.stem for p in args.tasks.iterdir()
                 if p.suffix == ".md" and ROLE.fullmatch(p.stem) and p.is_file() and not p.is_symlink()}
        if not 1 <= len(roles) <= 64:
            raise ValueError("Invalid role inventory")
        result = review_file(args.events, roles)
    except (UnicodeError, ValueError, OSError):
        parser.exit(2, "Supervisor evidence is unavailable or malformed. No work was counted.\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()

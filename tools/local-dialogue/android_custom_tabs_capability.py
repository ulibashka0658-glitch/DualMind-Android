"""Classify Android shell browser and service queries without logging components."""
import re
import sys
from pathlib import Path


COMPONENT = re.compile(r"([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*)/\.?[A-Za-z_$][A-Za-z0-9_.$]*")
LIMIT = 16_384


def packages(text: str, empty_message: str) -> set[str] | None:
    if len(text) > LIMIT:
        return None
    lines = text.strip().splitlines()
    if lines == [empty_message]:
        return set()
    matched = [COMPONENT.fullmatch(line) for line in lines]
    if not matched or not all(matched):
        return None
    return {match.group(1) for match in matched if match is not None}


def classify(activities: str, services: str) -> str:
    handlers = packages(activities, "No activities found")
    providers = packages(services, "No services found")
    if handlers is None or providers is None:
        return "inconclusive"
    return "candidate-present" if handlers & providers else "no-candidate"


def read_bounded(path: str) -> str:
    with Path(path).open("rb") as stream:
        return stream.read(LIMIT + 1).decode("ascii")


def read_result(path: str) -> str:
    try:
        return read_bounded(path)
    except (OSError, UnicodeError):
        return ""  # The classifier treats unavailable evidence as inconclusive.


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        return 2
    https, loopback, services = (read_result(path) for path in argv)
    print(
        "Android Custom Tabs capability (shell): "
        f"https={classify(https, services)} loopback={classify(loopback, services)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

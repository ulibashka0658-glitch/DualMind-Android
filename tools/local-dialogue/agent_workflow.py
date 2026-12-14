"""Resolve a reviewed local workflow. This tool cannot run model-supplied commands."""
import argparse
import hashlib
import json
from pathlib import Path


SOURCE_COMMIT = "522986dabe61efd8bee711a6ffe30df679cf6195"
LIMIT = 64 * 1024
SKILLS = {
    "debug": ("systematic-debugging", "4dde5f76c1be1fa303299b7396dfe628ea91ed46e77287886894192647ef7ea8",
              ("Reproduce the observed failure.", "Record evidence of the cause.", "Check the smallest fix.")),
    "test": ("test-driven-development", "64b03fce4aee5a97a93160cea8111f3ba13a17b7c001db4bd5836d67fd10705d",
             ("Add a test for the expected behavior.", "Record the failure before the change.", "Re-run after the change.")),
    "verify": ("verification-before-completion", "2befe7fc55bcadaa3d97dd9e8efeb633d2561c0ebe74c5a8b17c4d9e7e4520b3",
               ("Name the acceptance check.", "Read its fresh output.", "Do not mark a draft as complete.")),
}


def resolve_workflow(kind: str, root: Path) -> dict:
    """Use only the explicit request, known path and pinned content; do not emit source text."""
    if kind not in SKILLS:
        raise ValueError("Unknown workflow")
    name, expected, steps = SKILLS[kind]
    base = root.resolve(strict=True)
    skill = (base / "skills" / name / "SKILL.md").resolve(strict=True)
    if not skill.is_relative_to(base) or not skill.is_file():
        raise ValueError("Workflow must be a regular file inside the selected root")
    with skill.open("rb") as stream:
        contents = stream.read(LIMIT + 1)
    if len(contents) > LIMIT or hashlib.sha256(contents).hexdigest() != expected:
        raise ValueError("Workflow content does not match the reviewed pin")
    return {"workflow": name, "source_commit": SOURCE_COMMIT, "checklist": list(steps),
            "status": "instructions-only"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workflow", choices=SKILLS)
    parser.add_argument("--skills-root", type=Path, required=True, help="Local Superpowers repository")
    args = parser.parse_args()
    try:
        result = resolve_workflow(args.workflow, args.skills_root)
    except (OSError, RuntimeError, ValueError):
        parser.exit(2, "Could not verify the selected local workflow. Nothing was run.\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()

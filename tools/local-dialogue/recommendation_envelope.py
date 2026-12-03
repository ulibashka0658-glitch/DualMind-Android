"""Validate a recommendation as inert data; no fetching, execution or publishing."""
import argparse
import json
import sys

from issue_ledger import LedgerError, _comment_id, _validate_scope

SCHEMA_VERSION = 1
MAX_BODY_BYTES = 16_384
MAX_JSON_BYTES = 128 * 1024
FIELDS = {"schema_version", "source", "source_url", "status", "body"}
SOURCE_FIELDS = {"type", "repository", "issue", "comment_id"}


class EnvelopeError(ValueError):
    """Invalid or out-of-scope recommendation data."""


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise EnvelopeError("duplicate JSON field")
        result[key] = value
    return result


def make_envelope(body, comment_id, scope):
    try:
        repository, issue = _validate_scope(scope)
        comment_id = _comment_id(comment_id)
        if not isinstance(body, str) or not body.strip() or len(body.encode("utf-8")) > MAX_BODY_BYTES:
            raise EnvelopeError("invalid recommendation body")
    except (LedgerError, UnicodeError) as exc:
        raise EnvelopeError("invalid scope, comment ID or text") from exc
    return {
        "schema_version": SCHEMA_VERSION,
        "source": {"type": "github_issue_comment", "repository": repository,
                   "issue": issue, "comment_id": comment_id},
        "source_url": f"https://github.com/{repository}/issues/{issue}#issuecomment-{comment_id}",
        "status": "unverified",
        "body": body,
    }


def parse_envelope(raw, scope):
    if not isinstance(raw, bytes) or len(raw) > MAX_JSON_BYTES:
        raise EnvelopeError("invalid payload size")
    try:
        item = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_pairs)
    except (ValueError, RecursionError) as exc:
        raise EnvelopeError("invalid envelope JSON") from exc
    if not isinstance(item, dict) or set(item) != FIELDS:
        raise EnvelopeError("unexpected envelope fields")
    source = item["source"]
    if not isinstance(source, dict) or set(source) != SOURCE_FIELDS:
        raise EnvelopeError("unexpected provenance fields")
    if type(item["schema_version"]) is not int or type(source["issue"]) is not int:
        raise EnvelopeError("version and issue must be integers")
    canonical = make_envelope(item["body"], source["comment_id"], scope)
    if item != canonical:
        raise EnvelopeError("noncanonical or out-of-scope envelope")
    return canonical


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--issue", required=True, type=int)
    args = parser.parse_args()
    try:
        item = parse_envelope(sys.stdin.buffer.read(MAX_JSON_BYTES + 1), (args.repo, args.issue))
    except (EnvelopeError, OSError):
        parser.exit(1, "invalid recommendation envelope\n")
    print(json.dumps(item, ensure_ascii=False))


if __name__ == "__main__":
    main()

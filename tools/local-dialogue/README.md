# Local dialogue smoke test

This is one local model taking two roles, not a connection to ChatGPT.
Use an existing GGUF model and llama-server. Start a dedicated server in a
separate terminal that you can stop after the test:

```sh
llama-server --host 127.0.0.1 --port 8080 -m "$MODEL" \
  -t 2 -tb 2 -c 1024 -np 1 --reasoning off --no-warmup
```

From the repository root, confirm that health returns HTTP 200, then run:

```sh
curl -fsS --max-time 2 http://127.0.0.1:8080/health
journal_dir=$(mktemp -d)
timeout 180 python3 -B tools/local-dialogue/dialogue.py \
  --model "$MODEL" --port 8080 --turns 2 \
  --journal "$journal_dir/dialogue.jsonl" --topic "How should we test a backup?"
cat "$journal_dir/dialogue.jsonl"
python3 -B -m unittest discover -s tools/local-dialogue -v
```

Set `MODEL` to the GGUF path in both terminals. The journal path must be
new; existing logs are never overwritten. The caller supplies the path for
labelling the results, so use the same model loaded by the server.
The client allows 1–4 turns and requests at most 96 tokens each. It passes
the previous reply as serialized data, caps the request timeout at 60 seconds,
and returns a nonzero exit status if a turn fails. HTTP mode runs from the
POSIX main thread (Termux/Linux) and enforces a wall-clock deadline, including
slow response bodies.

The JSONL journal links turns with `run_id`, `message_id` and `reply_to`.
Each record also includes the role, model label, instruction version and
status. Use `--instruction-version 2` to opt in to explicit proposer/critic
guidance; version 1 remains the default. Existing versions are not edited;
new behavior gets a new version. Model responses and outside messages cannot
change the selected instruction. Failures contain an error type (and HTTP status when available),
not the upstream error body. Stop only the server that you started. Do not
expose it on a network interface.

## Local project notes

Keep the database outside the Git working tree, in a private directory.
Creation is explicit and refuses to overwrite an existing file.

```sh
python3 -B tools/local-dialogue/project_memory.py --db "$NOTES_DB" init
python3 -B tools/local-dialogue/project_memory.py --db "$NOTES_DB" add \
  --id sample --source operator --status verified --text "A reviewed test note"
python3 -B tools/local-dialogue/project_memory.py --db "$NOTES_DB" list
```

The store survives restarts and records the source, UTC timestamp and
verification status. The operator assigns the status; model-sourced content
must stay unverified. Notes are limited to 1024 UTF-8 bytes each and 1000
records per database. Duplicate IDs don't overwrite records. No notes are
automatically added to model prompts, executed, or sent to GitHub. Do not
store secrets or personal data.

The store needs an operator-owned directory with no group/other access (for
example, a directory made by `mktemp -d`). This is not a security boundary
against other processes running as the same user. The recorded verification
status is a declaration, not proof.

## Offline issue reply ledger

Choose a separate private database for each GitHub issue. All commands take
`--db FILE --repo owner/repo --issue NUMBER` before the subcommand. `issue_ledger.py`
supports `init`, `claim --source-id`, `get --source-id`, `uncertain --source-id`
and `confirm --source-id --publication-id`. Only the first claim is new.
A known v1 database can be bound once with `bind-legacy`; verify its source
and take a backup first. A mismatch fails without reserving or replying.
After a restart, both pending and uncertain rows require checking the
actual GitHub thread before any retry. Record a publication ID only for a
verified reply. If there is no verified match, keep the record pending or
uncertain: the CLI does not reset or automatically retry it. A designated
sender must resolve ambiguous cases outside this module; never infer identity
from a comment signature.
This module does not contact GitHub, verify authors or keep comment bodies.

## Recommendation envelope (offline)

`recommendation_envelope.py --repo owner/repo --issue NUMBER` accepts a
single JSON envelope on stdin. The schema contains a bounded body, a
GitHub issue-comment ID, the canonical source link and version 1. Its
status is always `unverified`; a matching URL does not authenticate
the author or prove the text came from GitHub. Source metadata must be
verified by the caller using its trusted connector. The module validates
and prints data only. It never uses the contents as a command, model
instruction, memory entry or GitHub publication.

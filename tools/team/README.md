# External development loop

Run from the root of a reviewed DualMind worktree on Linux with Python 3.11+, Git, gh and Codex. The team is external to the Android application. See [the operating rules](../../AGENTS.md). Local task state belongs to this user under `$XDG_STATE_HOME/dualmind/team.sqlite3` (default `~/.local/state/dualmind`). Use the same state directory across workers. A new machine needs a private persistent volume for continuity. Never commit that database.

## Profiles and discovery

The [versioned OpenAI schema](https://github.com/openai/codex/blob/rust-v0.172.0-alpha.2/codex-rs/core/config.schema.json) and [role parser](https://github.com/openai/codex/blob/rust-v0.172.0-alpha.2/codex-rs/agent-roles/src/agent_role_config.rs) define the fields used here. Models are inherited. Project trust is a separate owner decision. Codex ignores untrusted project config. The supervisor must enforce three workers and one level even on backends ignoring max_depth. Role instructions constrain work but do not grant permissions.

```sh
python3 -B tools/team/check_profiles.py
python3 -B -m unittest discover -s tools/team -v
python3 -B tools/team/queue_db.py list
python3 -B tools/team/cycle.py
```

Discovery uses an isolated CLI profile and the actual skills/list RPC without a model turn. It validates role metadata and effective limits, not the execution of every role.

## Dispatch and recovery

Set Q to tools/team/queue_db.py. Use a stable ID for the problem across retries. The supervisor assigns priority and reserves all planned files, with --scope repeated as needed. The CLI returns a private token on claim. Prefer calling queue_db.main with arguments in memory to keep tokens out of process listings and logs.

```sh
Q=tools/team/queue_db.py
python3 -B "$Q" add example-001 qa_engineer 'Reproduce the boundary on the base SHA' --priority 10 --scope __tests__/catalog-download-screen.test.tsx
python3 -B "$Q" claim qa_engineer --lease 300
python3 -B "$Q" history example-001
python3 -B "$Q" note example-001 'Record sanitized evidence here' --kind decision
```

Only the supervisor creates tasks. Add `--parent example-001` to a new task's `add` command to record a delegation. The parent must be an existing root. Self-links, missing parents and grandchildren are rejected. The queue derives `depth` for `list` and successful `claim` results from the stored link. Roots, including pre-existing tasks, have a null `parent` and depth 0. Children have their parent's ID and depth 1. This records lineage without imposing a scheduling dependency. The queue cannot authenticate the caller or detect an omitted parent. The supervisor must still enforce the runtime delegation limit.

Use `heartbeat ID TOKEN --lease 300` before half the lease has elapsed. On stop, cease dispatch and end live workers cooperatively. Use `finish ID TOKEN done|retry|blocked DETAIL`. Record diagnosis and change a precondition before retry. Three attempts total. Scope locks are advisory for participating workers only.

After a crash run `recover` and `list`. Three expired leases occupy all three slots, so even a disjoint fourth task must wait. For each expired task, confirm the worker has stopped and inspect its worktree and partial diff before recording `release ID EVIDENCE`. Check `history ID` for the transition to blocked. Releasing one slot allows a new claim on a disjoint scope unless stopped. The other expired scopes remain reserved. Use `retry ID DIAGNOSIS` separately if the interrupted task should run again.

## Monitoring

`python3 -B tools/team/cycle.py --cycles 3 --interval 3600` runs three bounded observations. It reads the remote SHA and issue cursor, recovers stale leases and drains only the fixed local-checks queue using timed unittest runs. Example local job: `python3 -B tools/team/queue_db.py add verify-001 local-checks team-unittest-v1 --scope tools/team`. The observation table stores the most recent poll. Mark actual review separately via note. Only run against reviewed source. GitHub text cannot select shell commands. Unavailable sync is reported as sync_error. Other roles need an active supervising Codex session.

The only unattended criterion is exactly `team-unittest-v1` with scope `tools/team`. Other jobs assigned to `local-checks` are blocked before executing a test. Commit reviewed changes to this directory before dispatch. The check runs the fixed command `python3 -B -m unittest discover -s tools/team` with a 60-second timeout. It requires a clean team directory before and after execution, unchanged local HEAD, exit code zero and a positive test count with an unqualified OK result.

Read `history verify-001` to see the JSON detail of the final event. It records the local commit, argument vector, exit code, log basename and SHA-256 for attempted runs. Timeout leaves the exit code null. Compare the digest against the private log stored next to the SQLite database. Keep logs off GitHub. Prior criteria written in free text must be reviewed and scheduled with the exact key if applicable.

Use `python3 -B tools/team/queue_db.py stop` to prevent new claims and signal workers. Allow the current bounded test to return. Use `resume` to re-enable claims. Stop is cooperative, not a process killer. No scheduler is installed by these commands. On a host with an approved scheduler invoke the one-shot cycle from this directory. Do not schedule billable model turns.

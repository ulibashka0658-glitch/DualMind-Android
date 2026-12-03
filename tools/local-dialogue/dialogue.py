"""Bounded local-only dialogue. Model output is data, never executable instructions."""
import argparse
import json
import re
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.request
import uuid
from contextlib import contextmanager
from pathlib import Path

from instructions import INSTRUCTIONS, build_prompt, get_instruction


def extract_response(stdout, prompt):
    marker = "> " + prompt
    if marker in stdout:
        stdout = stdout.split(marker, 1)[1]
    elif "available commands:" in stdout:
        # CLI may wrap the echoed prompt; compare whitespace-normalized text.
        pattern = r"\s*".join(re.escape(char) for char in prompt if not char.isspace())
        match = re.search(r">\s+" + pattern, stdout)
        if not match:
            raise ValueError("unrecognized CLI output")
        stdout = stdout[match.end():]
    stdout = re.split(r"\n\[ Prompt:|\nExiting\.\.\.", stdout, maxsplit=1)[0].strip()
    if not stdout:
        raise ValueError("empty model response")
    return stdout[-4000:]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class DeadlineUnavailable(RuntimeError):
    """The CLI cannot arm its real-time timeout without taking over a timer."""


@contextmanager
def http_deadline(seconds):
    """Apply a wall-clock limit, including reads from a slow streaming peer.

    The CLI runs on the POSIX main thread and owns SIGALRM for this request.
    Do not replace an alarm that another part of the process already owns.
    """
    if not hasattr(signal, "setitimer") or threading.current_thread() is not threading.main_thread():
        raise DeadlineUnavailable("the HTTP deadline needs a POSIX main thread")
    if signal.getitimer(signal.ITIMER_REAL) != (0.0, 0.0):
        raise DeadlineUnavailable("the HTTP deadline cannot replace an active alarm")

    def expired(signum, frame):
        raise TimeoutError("local model HTTP deadline exceeded")

    previous_handler = signal.signal(signal.SIGALRM, expired)
    try:
        signal.setitimer(signal.ITIMER_REAL, seconds)
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_handler)


def http_response(port, prompt, timeout):
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}/v1/chat/completions",
        data=json.dumps({"messages": [{"role": "user", "content": prompt}],
                         "max_tokens": 96, "stream": False}).encode(),
        headers={"Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with http_deadline(timeout), opener.open(request, timeout=timeout) as response:
        raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError("model response exceeds 64 KiB")
        payload = json.loads(raw)
    try:
        answer = payload["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise ValueError("invalid response") from exc
    if not isinstance(answer, str) or not answer.strip():
        raise ValueError("empty response")
    return answer.strip()[:4000]


def run(model, journal, topic, turns=2, runner=subprocess.run, port=None,
        instruction_version=1):
    if not 1 <= turns <= 4:
        raise ValueError('turns must be 1..4')
    if port is not None and not 1 <= port <= 65535:
        raise ValueError('port must be 1..65535')
    instruction = get_instruction(instruction_version)
    history = []
    deadline = time.monotonic() + 180
    run_id = uuid.uuid4().hex
    with Path(journal).open('x', encoding='utf-8') as log:
        for i in range(turns):
            role = ('local-proposer', 'local-critic')[i % 2]
            metadata = {
                "run_id": run_id,
                "message_id": f"{run_id}:{i + 1}",
                "reply_to": history[-1]["message_id"] if history else None,
                "role": role,
                "model": Path(model).name,
                "instruction_version": instruction.version,
            }
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                entry = {**metadata, 'status': 'error', 'error': 'DeadlineExceeded'}
                log.write(json.dumps(entry) + '\n')
                log.flush()
                history.append(entry)
                break
            prompt = build_prompt(instruction, role, topic, history[-1] if history else None)
            try:
                if port is not None:
                    answer = http_response(port, prompt, min(60, remaining))
                else:
                    result = runner(['llama-cli', '-m', str(model), '-c', '1024', '-n', '96', '-t', '2', '-st', '--no-display-prompt', '--simple-io', '--no-warmup', '--reasoning', 'off', '--log-disable', '-p', prompt], capture_output=True, text=True, timeout=min(60, remaining), check=True)
                    answer = extract_response(result.stdout, prompt)
                entry = {**metadata, 'status': 'ok', 'text': answer}
            except urllib.error.HTTPError as exc:
                entry = {**metadata, 'status': 'error', 'error': 'HTTPError',
                         'http_status': exc.code}
                exc.close()
            except urllib.error.URLError as exc:
                error = 'TimeoutError' if isinstance(exc.reason, TimeoutError) else type(exc).__name__
                entry = {**metadata, 'status': 'error', 'error': error}
            except (subprocess.SubprocessError, OSError, ValueError, DeadlineUnavailable) as exc:
                entry = {**metadata, 'status': 'error', 'error': type(exc).__name__}
            log.write(json.dumps(entry, ensure_ascii=False) + '\n')
            log.flush()
            history.append(entry)
            if 'error' in entry:
                break
    return history


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--model', required=True)
    p.add_argument('--journal', required=True)
    p.add_argument('--topic', required=True)
    p.add_argument('--turns', type=int, default=2)
    p.add_argument('--port', type=int, help='Existing loopback llama-server port')
    p.add_argument('--instruction-version', type=int, choices=sorted(INSTRUCTIONS), default=1)
    a = p.parse_args()
    result = run(a.model, a.journal, a.topic, a.turns, port=a.port,
                 instruction_version=a.instruction_version)
    raise SystemExit(1 if any('error' in entry for entry in result) else 0)

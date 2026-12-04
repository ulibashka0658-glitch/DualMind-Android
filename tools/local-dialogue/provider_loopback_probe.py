"""Ephemeral device-local OpenAI-compatible fixture: no user data or real APIs."""

import json
from expo_loopback_probe import ProbeHandler, ProbeServer, SESSION_PATTERN

PHASES = {f"/{phase}/v1/chat/completions": phase for phase in ("before-headers", "after-chunk")}
DUMMY_MESSAGES = [{"role": "user", "content": "fixture"}]
CHUNK = b'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture","choices":[{"index":0,"delta":{"content":"fixture"},"finish_reason":null}]}\n\n'


class ProviderProbeHandler(ProbeHandler):
    def do_POST(self):
        phase = PHASES.get(self.path)
        sessions = self.headers.get_all("X-DualMind-Probe", [])
        auth = self.headers.get_all("Authorization", [])
        sizes = self.headers.get_all("Content-Length", [])
        self.close_connection = True
        if (not phase or len(sessions) != 1 or not SESSION_PATTERN.fullmatch(sessions[0])
                or auth != ["Bearer dualmind-loopback"] or len(sizes) != 1
                or self.headers.get("Transfer-Encoding") or not sizes[0].isascii()
                or not sizes[0].isdigit() or len(sizes[0]) > 4 or not 1 <= int(sizes[0]) <= 1024):
            self.send_error(400)
            return
        try:
            body = json.loads(self.rfile.read(int(sizes[0])))
        except (ValueError, OSError):
            self.send_error(400)
            return
        if body != {"model": "fixture", "messages": DUMMY_MESSAGES, "stream": True}:
            self.send_error(400)
            return
        self.respond_and_observe(sessions[0], phase, CHUNK)


if __name__ == "__main__":
    with ProbeServer(("127.0.0.1", 18766), handler=ProviderProbeHandler) as server:
        print("Ready for dev/QA model request diagnostic; exits after two connections or 120 seconds.", flush=True)
        server.run()

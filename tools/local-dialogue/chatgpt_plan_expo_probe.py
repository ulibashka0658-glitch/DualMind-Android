"""Loopback-only fixture for checkExpoLocalTextTurn; accepts no actual chat data."""
import argparse
import json
import secrets
import select
import socket

from expo_loopback_probe import ProbeHandler, ProbeServer

EXPECTED_REQUEST = {
    "model": "fixture-model",
    "store": False,
    "stream": True,
    "input": [{"role": "user", "content": "Локальный вопрос"}],
}
TEXT = "Локальный ответ 🌿"
FOLLOWUP = "Повтори контекст"
FOLLOWUP_TEXT = "Контекст подтверждён"


def event(payload):
    return ("data: " + json.dumps(payload, ensure_ascii=False) + "\n\n").encode()


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON field")
        result[key] = value
    return result


class TextProbeHandler(ProbeHandler):
    hold_open = False
    peer_deadline = 6

    def reject_request(self):
        if not self.hold_open:
            self.report("request-refused")
        self.send_error(400)

    def do_POST(self):
        self.close_connection = True
        if not self.hold_open:
            self.report("request-seen")
        lengths = self.headers.get_all("Content-Length", [])
        if (self.path != "/completed" or len(lengths) != 1
                or not lengths[0].isascii() or not lengths[0].isdecimal()
                or len(lengths[0]) > 4 or not 1 <= int(lengths[0]) <= 1024
                or self.headers.get("Content-Type") != "application/json"
                or any(name in self.headers for name in (
                    "Authorization", "Proxy-Authorization", "Cookie", "Transfer-Encoding"))):
            self.reject_request()
            return
        try:
            size = int(lengths[0])
            body = self.rfile.read(size)
            if len(body) != size:
                raise ValueError("Truncated request body")
            request = json.loads(body.decode("utf-8"), object_pairs_hook=unique_fields)
        except (UnicodeError, ValueError):
            self.reject_request()
            return
        if not isinstance(request, dict) or request.get("store") is not False or request.get("stream") is not True:
            self.reject_request()
            return
        reply = self.reply_for(request)
        if reply is None:
            self.reject_request()
            return

        delta = event({
            "type": "response.output_text.delta", "sequence_number": 1,
            "item_id": "msg_fixture", "output_index": 0, "content_index": 0, "delta": reply,
        })
        completed = event({
            "type": "response.completed", "sequence_number": 2,
            "response": {"status": "completed", "output": [{
                "type": "message", "status": "completed", "role": "assistant", "id": "msg_fixture",
                "content": [{"type": "output_text", "text": reply}],
            }]},
        })
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(delta) + len(completed)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(delta)
        if not self.hold_open:
            self.wfile.write(completed)
            self.wfile.flush()
            self.report("completed-frame-sent")
            return
        self.wfile.flush()
        self.report("first-chunk")
        # Never send the terminal event in this mode. A close after server expiry is not a pass.
        closed = False
        try:
            readable, _, _ = select.select([self.connection], [], [], self.peer_deadline)
            closed = bool(readable) and not self.connection.recv(1, socket.MSG_PEEK)
        except ConnectionResetError:
            closed = True
        self.report("peer-closed" if closed and not self.server.timed_out else "peer-close-not-observed")

    def reply_for(self, request):
        return TEXT if request == EXPECTED_REQUEST else None

    def report(self, event_name):
        print(f"local-text: {event_name}", flush=True)


class HeldTextProbeHandler(TextProbeHandler):
    hold_open = True


class CiTextProbeHandler(TextProbeHandler):
    def do_POST(self):
        if not getattr(self.server, "ci_ready_seen", False):
            self.close_connection = True
            self.report("request-seen")
            self.report("request-refused")
            self.send_error(409)
            return
        super().do_POST()

    def do_GET(self):
        self.close_connection = True
        sizes = self.headers.get_all("Content-Length", [])
        if (self.path != "/ci-ready" or sizes not in ([], ["0"])
                or any(name in self.headers for name in (
                    "Authorization", "Proxy-Authorization", "Cookie", "Transfer-Encoding"))):
            self.send_error(400)
            return
        self.send_response(204)
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.flush()
        self.server.ci_ready_seen = True
        self.report("ci-ready")


class CiHeldTextProbeHandler(CiTextProbeHandler):
    hold_open = True
    peer_deadline = 12


class ContinuityProbeServer(ProbeServer):
    max_connections = 3  # readiness GET and exactly two synthetic POSTs

    def __init__(self, address, **kwargs):
        self.dialogue_turn = 0
        self.dialogue_rejected = False
        self.first_reply = f"{TEXT} {secrets.token_hex(12)}"
        super().__init__(address, **kwargs)


class CiContinuityTextProbeHandler(CiTextProbeHandler):
    def reject_request(self):
        self.server.dialogue_rejected = True
        super().reject_request()

    def do_POST(self):
        if not getattr(self.server, "ci_ready_seen", False):
            self.server.dialogue_rejected = True
        super().do_POST()

    def do_GET(self):
        if self.server.dialogue_rejected or getattr(self.server, "ci_ready_seen", False):
            self.close_connection = True
            self.reject_request()
            return
        super().do_GET()

    def reply_for(self, request):
        if self.server.dialogue_rejected:
            return None
        if self.server.dialogue_turn == 0:
            if request != EXPECTED_REQUEST:
                return None
            self.server.dialogue_turn = 1
            self.report("turn-1-accepted")
            return self.server.first_reply
        expected = {
            **EXPECTED_REQUEST,
            "input": [
                *EXPECTED_REQUEST["input"],
                {"role": "assistant", "content": self.server.first_reply},
                {"role": "user", "content": FOLLOWUP},
            ],
        }
        if self.server.dialogue_turn != 1 or request != expected:
            return None
        self.server.dialogue_turn = 2
        self.report("turn-2-accepted")
        return FOLLOWUP_TEXT


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--hold-open", action="store_true", help="Send one SSE chunk and observe peer close")
    mode.add_argument("--ci-ready", action="store_true", help="Allow the isolated CI readiness check")
    mode.add_argument("--ci-held", action="store_true", help="Hold an isolated CI stream open for cancellation")
    mode.add_argument("--ci-continuity", action="store_true", help="Require a second synthetic turn to carry the first reply")
    args = parser.parse_args()
    server_type = ContinuityProbeServer if args.ci_continuity else ProbeServer
    if args.ci_continuity:
        handler = CiContinuityTextProbeHandler
    elif args.ci_held:
        handler = CiHeldTextProbeHandler
    elif args.ci_ready:
        handler = CiTextProbeHandler
    else:
        handler = HeldTextProbeHandler if args.hold_open else TextProbeHandler
    with server_type(("127.0.0.1", 18766), handler=handler, request_timeout=15 if args.ci_held else 8) as server:
        print(f"Local text QA ready; exits after {server.max_connections} connections or 120 seconds.", flush=True)
        server.run()


if __name__ == "__main__":
    main()

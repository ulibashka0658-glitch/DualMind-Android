"""Loopback-only fixture for checkExpoLocalTextTurn; accepts no actual chat data."""
import json

from expo_loopback_probe import ProbeHandler, ProbeServer

EXPECTED_REQUEST = {
    "model": "fixture-model",
    "store": False,
    "stream": True,
    "input": [{"role": "user", "content": "Локальный вопрос"}],
}
TEXT = "Локальный ответ 🌿"


def event(payload):
    return ("data: " + json.dumps(payload, ensure_ascii=False) + "\n\n").encode()


class TextProbeHandler(ProbeHandler):
    def do_POST(self):
        self.close_connection = True
        lengths = self.headers.get_all("Content-Length", [])
        if (self.path != "/completed" or len(lengths) != 1
                or not lengths[0].isascii() or not lengths[0].isdecimal()
                or len(lengths[0]) > 4 or not 1 <= int(lengths[0]) <= 1024
                or self.headers.get("Content-Type") != "application/json"
                or any(name in self.headers for name in (
                    "Authorization", "Proxy-Authorization", "Cookie", "Transfer-Encoding"))):
            self.send_error(400)
            return
        try:
            request = json.loads(self.rfile.read(int(lengths[0])).decode("utf-8"))
        except (UnicodeError, ValueError):
            self.send_error(400)
            return
        if request != EXPECTED_REQUEST or request.get("store") is not False or request.get("stream") is not True:
            self.send_error(400)
            return

        wire = event({
            "type": "response.output_text.delta", "sequence_number": 1,
            "item_id": "msg_fixture", "output_index": 0, "content_index": 0, "delta": TEXT,
        }) + event({
            "type": "response.completed", "sequence_number": 2,
            "response": {"status": "completed", "output": [{
                "type": "message", "status": "completed", "role": "assistant", "id": "msg_fixture",
                "content": [{"type": "output_text", "text": TEXT}],
            }]},
        })
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(wire)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(wire)


def main():
    with ProbeServer(("127.0.0.1", 18766), handler=TextProbeHandler) as server:
        print("Local text QA ready; exits after two connections or 120 seconds.", flush=True)
        server.run()


if __name__ == "__main__":
    main()

"""Ephemeral device-local fixture for the development Expo HTTP diagnostic."""
import select
import socket
import time
from http.server import BaseHTTPRequestHandler, HTTPServer


class ProbeHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_POST(self):
        phases = {"/before-headers": "before-headers", "/after-chunk": "after-chunk"}
        phase = phases.get(self.path)
        self.close_connection = True
        if not phase or self.headers.get("Authorization") or self.headers.get("Content-Length", "0") != "0":
            self.send_error(400)
            return
        print(f"{phase}: request", flush=True)
        try:
            if phase == "after-chunk":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", "1024")
                self.end_headers()
                self.wfile.write(b'data: "fixture"\n\n')
                self.wfile.flush()
            readable, _, _ = select.select([self.connection], [], [], 6)
            if readable and not self.connection.recv(1, socket.MSG_PEEK):
                print(f"{phase}: peer-closed", flush=True)
            else:
                print(f"{phase}: peer-close-not-observed", flush=True)
        except (BrokenPipeError, ConnectionResetError):
            print(f"{phase}: peer-closed", flush=True)


def main():
    with HTTPServer(("127.0.0.1", 18765), ProbeHandler) as server:
        server.timeout = 1
        print("Ready for dev diagnostic; exits after two requests or 120 seconds.", flush=True)
        deadline = time.monotonic() + 120
        count = 0

        original = server.finish_request

        def finish(req, address):
            nonlocal count
            count += 1
            original(req, address)

        server.finish_request = finish
        while count < 2 and time.monotonic() < deadline:
            server.handle_request()


if __name__ == "__main__":
    main()

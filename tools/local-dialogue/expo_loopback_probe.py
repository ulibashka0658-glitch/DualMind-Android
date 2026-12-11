"""Ephemeral device-local fixture for the development Expo HTTP diagnostic."""
import re
import select
import socket
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Timer

SESSION_PATTERN = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


class ProbeHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_POST(self):
        phases = {"/before-headers": "before-headers", "/after-chunk": "after-chunk"}
        phase = phases.get(self.path)
        sessions = self.headers.get_all("X-DualMind-Probe", [])
        self.close_connection = True
        if (not phase or len(sessions) != 1 or not SESSION_PATTERN.fullmatch(sessions[0])
                or self.headers.get("Authorization") or self.headers.get("Transfer-Encoding")
                or self.headers.get("Content-Length", "0") != "0"):
            if not self.server.timed_out:
                try:
                    self.send_error(400)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return
        self.respond_and_observe(sessions[0], phase, b'data: "fixture"\n\n')

    def respond_and_observe(self, session, phase, chunk):
        label = f"{session} {phase}"
        print(f"{label}: request", flush=True)
        try:
            if phase == "after-chunk":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", "1024")
                self.end_headers()
                self.wfile.write(chunk)
                self.wfile.flush()
            readable, _, _ = select.select([self.connection], [], [], 6)
            closed = readable and not self.connection.recv(1, socket.MSG_PEEK)
            if closed and not self.server.timed_out:
                print(f"{label}: peer-closed", flush=True)
            else:
                print(f"{label}: peer-close-not-observed", flush=True)
        except (BrokenPipeError, ConnectionResetError):
            outcome = "peer-close-not-observed" if self.server.timed_out else "peer-closed"
            print(f"{label}: {outcome}", flush=True)


class ProbeServer(HTTPServer):
    max_connections = 2

    def __init__(self, address, *, lifetime=120, request_timeout=8, handler=ProbeHandler):
        super().__init__(address, handler)
        self.deadline = time.monotonic() + lifetime
        self.request_timeout = request_timeout
        self.count = 0
        self.timed_out = False

    def process_request(self, request, client_address):
        self.count += 1
        self.timed_out = False
        remaining = min(self.request_timeout, self.deadline - time.monotonic())
        if remaining <= 0:
            self.shutdown_request(request)
            return

        def expire():
            self.timed_out = True
            try:
                request.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        timer = Timer(remaining, expire)
        timer.daemon = True
        timer.start()
        try:
            super().process_request(request, client_address)
        finally:
            timer.cancel()
            timer.join()

    def run(self):
        while self.count < self.max_connections:
            remaining = self.deadline - time.monotonic()
            if remaining <= 0:
                break
            self.timeout = min(1, remaining)
            self.handle_request()


def main():
    with ProbeServer(("127.0.0.1", 18765)) as server:
        print("Ready for dev diagnostic; exits after two connections or 120 seconds.", flush=True)
        server.run()


if __name__ == "__main__":
    main()

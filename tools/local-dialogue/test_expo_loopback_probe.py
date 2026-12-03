import contextlib
import io
import socket
import threading
import time
import unittest

from expo_loopback_probe import ProbeServer


class ExpoLoopbackProbeTests(unittest.TestCase):
    def test_server_reports_disconnect_for_two_correlated_phases(self):
        session = "01234567-abcd-0123-abcd-0123456789ab"
        out = io.StringIO()
        with ProbeServer(("127.0.0.1", 0), lifetime=3) as server:
            with contextlib.redirect_stdout(out):
                thread = threading.Thread(target=server.run)
                thread.start()
                try:
                    for phase in ("before-headers", "after-chunk"):
                        with socket.create_connection(server.server_address, timeout=1) as client:
                            client.sendall((f"POST /{phase} HTTP/1.1\r\n"
                                            "Host: 127.0.0.1\r\n"
                                            f"X-DualMind-Probe: {session}\r\n"
                                            "Content-Length: 0\r\n\r\n").encode())
                            if phase == "after-chunk":
                                body = b""
                                while b'data: "fixture"' not in body:
                                    chunk = client.recv(1024)
                                    self.assertTrue(chunk)
                                    body += chunk
                finally:
                    thread.join(timeout=4)
                self.assertFalse(thread.is_alive())
                self.assertEqual(server.count, 2)
        for phase in ("before-headers", "after-chunk"):
            self.assertIn(f"{session} {phase}: peer-closed", out.getvalue())

    def test_partial_headers_do_not_keep_server_past_deadline(self):
        with ProbeServer(("127.0.0.1", 0), lifetime=0.25, request_timeout=2) as server:
            started = time.monotonic()
            with socket.create_connection(server.server_address, timeout=1) as client:
                client.sendall(b"POST /before-headers HTTP/1.1\r\nHost:")
                server.run()
                self.assertEqual(client.recv(1), b"")
            self.assertLess(time.monotonic() - started, 1)

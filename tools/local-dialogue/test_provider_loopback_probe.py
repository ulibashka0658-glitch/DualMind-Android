import http.client
import json
import threading
import unittest

from expo_loopback_probe import ProbeServer
from provider_loopback_probe import ProviderProbeHandler


class ProviderLoopbackProbeTests(unittest.TestCase):
    def test_refuses_any_non_fixture_credential_or_message(self):
        session = "01234567-abcd-0123-abcd-0123456789ab"
        with ProbeServer(("127.0.0.1", 0), lifetime=3, handler=ProviderProbeHandler) as server:
            thread = threading.Thread(target=server.run)
            thread.start()
            try:
                for auth, content in (("other-token", "fixture"), ("dualmind-loopback", "other-message")):
                    connection = http.client.HTTPConnection(*server.server_address, timeout=1)
                    try:
                        connection.request(
                            "POST", "/after-chunk/v1/chat/completions",
                            json.dumps({"model": "fixture", "stream": True,
                                        "messages": [{"role": "user", "content": content}]}),
                            {"Authorization": f"Bearer {auth}", "X-DualMind-Probe": session},
                        )
                        self.assertEqual(connection.getresponse().status, 400)
                    finally:
                        connection.close()
            finally:
                thread.join(timeout=4)
            self.assertFalse(thread.is_alive())

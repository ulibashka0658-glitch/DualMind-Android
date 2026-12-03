import json
import subprocess
import tempfile
import threading
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import unittest
from unittest.mock import patch
from pathlib import Path
from dialogue import run, extract_response

class DialogueTests(unittest.TestCase):
    def test_exchange(self):
        calls = []
        def fake(args, **kwargs):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, stdout='test response', stderr='')
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'log.jsonl'
            result = run('model.gguf', path, 'topic', runner=fake)
            self.assertEqual([x['role'] for x in result], ['local-proposer', 'local-critic'])
            self.assertIn('test response', calls[1][-1])
            self.assertNotIn('\n', calls[1][-1])
            self.assertEqual(len(path.read_text().splitlines()), 2)
            with self.assertRaises(FileExistsError):
                run('model.gguf', path, 'topic', runner=fake)
    def test_timeout_stops(self):
        def fake(args, **kwargs):
            raise subprocess.TimeoutExpired(args, 1)
        with tempfile.TemporaryDirectory() as d:
            result = run('model.gguf', Path(d)/'log', 'topic', runner=fake)
            self.assertEqual(len(result), 1)
            self.assertEqual(result[0]['error'], 'TimeoutExpired')
    def test_cli_output(self):
        self.assertEqual(extract_response("available commands:\n> topic\nanswer\n[ Prompt: 1 t/s ]\nExiting...", "topic"), "answer")
        with self.assertRaises(ValueError):
            extract_response("available commands:", "topic")
        with self.assertRaises(ValueError):
            extract_response("", "topic")
    def test_wrapped_prompt(self):
        self.assertEqual(extract_response("available commands:\n> long\n prompt\nanswer\nExiting...", "long prompt"), "answer")
    def test_midword_wrapped_prompt(self):
        self.assertEqual(extract_response("available commands:\n> lo\nng pro\nmpt\nanswer\nExiting...", "long prompt"), "answer")
    def test_deadline_logged(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'log'
            with patch('dialogue.time.monotonic', side_effect=[0, 181]):
                result = run('model', path, 'topic', runner=lambda *a, **k: self.fail('unexpected generation'))
            self.assertEqual(result[0]['error'], 'DeadlineExceeded')
            self.assertEqual(json.loads(path.read_text()), result[0])

    def test_bounds(self):
        with self.assertRaises(ValueError):
            run('model', 'unused', 'topic', turns=5)


class HttpDialogueTests(unittest.TestCase):
    def test_loopback_exchange_and_context(self):
        requests = []
        answers = ("Код проверки: синий кварц", "Синий кварц получен")

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                size = int(self.headers["Content-Length"])
                requests.append((self.path, json.loads(self.rfile.read(size))))
                body = json.dumps({"choices": [{"message": {
                    "content": answers[len(requests) - 1]
                }}]}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                with tempfile.TemporaryDirectory() as d:
                    journal = Path(d) / "dialogue.jsonl"
                    result = run("model.gguf", journal, "topic", port=server.server_port)
                    self.assertEqual([x["text"] for x in result], list(answers))
                    self.assertEqual([json.loads(x) for x in journal.read_text().splitlines()], result)
            finally:
                server.shutdown()
                thread.join()

        self.assertEqual([path for path, _ in requests], ["/v1/chat/completions"] * 2)
        for _, body in requests:
            self.assertEqual(body["max_tokens"], 96)
            self.assertIs(body["stream"], False)
        first = requests[0][1]["messages"][0]["content"]
        second = requests[1][1]["messages"][0]["content"]
        self.assertEqual(json.loads(first.split("Prior messages: ", 1)[1]), [])
        self.assertEqual(json.loads(second.split("Prior messages: ", 1)[1]), [
            {"role": "local-proposer", "text": answers[0]}
        ])

    def test_http_timeout_stops_and_records_error(self):
        with tempfile.TemporaryDirectory() as d:
            journal = Path(d) / "dialogue.jsonl"
            with patch("dialogue.http_response", side_effect=urllib.error.URLError(
                TimeoutError("timed out")
            )) as request:
                result = run("model.gguf", journal, "topic", turns=4, port=8080)
            request.assert_called_once()
            self.assertGreater(request.call_args.args[2], 0)
            self.assertLessEqual(request.call_args.args[2], 60)
            self.assertEqual(result, [{"role": "local-proposer", "error": "TimeoutError"}])
            self.assertEqual(json.loads(journal.read_text()), result[0])

    def test_http_does_not_follow_redirects(self):
        from dialogue import NoRedirect
        self.assertIsNone(NoRedirect().redirect_request(
            None, None, 302, "", {}, "http://example.invalid/"
        ))

    def test_invalid_port(self):
        with self.assertRaises(ValueError):
            run("model", "unused", "topic", port=65536)


if __name__ == '__main__':
    unittest.main()

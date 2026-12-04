"""Device-local QA browser landing page. Contains no login, tokens or user data."""

from html import escape
from urllib.parse import parse_qs, urlsplit

from expo_loopback_probe import ProbeHandler, ProbeServer, SESSION_PATTERN

CALLBACK = "dualmind-qa://settings"


class BrowserReturnHandler(ProbeHandler):
    def do_GET(self):
        target = urlsplit(self.path)
        self.close_connection = True
        query = parse_qs(target.query, keep_blank_values=True, max_num_fields=4) if target.query.count("&") < 4 else {}
        values = query.get("state", [])
        if (target.path != "/qa-browser" or target.scheme or target.netloc or target.fragment
                or set(query) != {"state"} or len(values) != 1 or not SESSION_PATTERN.fullmatch(values[0])):
            self.send_error(404)
            return
        nonce = values[0]
        callback = escape(CALLBACK + "?qa_browser_state=" + nonce, quote=True)
        page = ('<!doctype html><meta charset="utf-8"><title>DualMind QA</title>'
                '<h1>Проверка браузера DualMind QA</h1>'
                '<p>Здесь нет входа в аккаунт или запроса данных.</p>'
                f'<a href="{callback}">Вернуться в DualMind QA</a>').encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'none'; base-uri 'none'; form-action 'none'")
        self.send_header("Content-Length", str(len(page)))
        self.end_headers()
        self.wfile.write(page)
        print(f"{nonce}: fixture-page-served", flush=True)


if __name__ == "__main__":
    with ProbeServer(("127.0.0.1", 18767), handler=BrowserReturnHandler) as server:
        print("Ready for dev/QA browser diagnostic; exits after two connections or 120 seconds.", flush=True)
        server.run()

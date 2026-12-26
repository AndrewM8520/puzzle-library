import json
import struct
import threading
import urllib.error
import urllib.request

import pytest

import server


def jpeg(width=40, height=30, extra=b""):
    """The start of a JPEG, which is as far as the server ever looks. `extra` makes it a different photo."""
    return (b"\xff\xd8\xff\xe0" + struct.pack(">H", 2 + len(extra)) + extra
            + b"\xff\xc0" + struct.pack(">HBHHB", 11, 8, height, width, 3) + b"\0" * 12 + b"\xff\xd9")


class Client:
    """Talks to a real server on a spare port, the way the page does."""

    def __init__(self, base):
        self.base = base

    def raw(self, method, path, data=None, headers=None):
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        status, _, raw = self.raw(method, path, data, {"Content-Type": "application/json"})
        return status, json.loads(raw)

    def add(self, title, **fields):
        status, puzzle = self.call("POST", "/api/puzzles", {"title": title, **fields})
        assert status == 201, puzzle
        return puzzle

    def patch(self, puzzle, **fields):
        return self.call("PATCH", f"/api/puzzles/{puzzle['id']}", fields)

    def upload(self, body, path="/api/photos"):
        status, _, raw = self.raw("POST", path, body, {"Content-Type": "image/jpeg"})
        return status, json.loads(raw)

    def puzzles(self):
        return self.call("GET", "/api/puzzles")[1]["puzzles"]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "DATA_DIR", str(tmp_path))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("ALLOWED_HOSTS", raising=False)
    httpd = server.make_server("127.0.0.1", 0)
    thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.01})
    thread.start()
    yield Client(f"http://127.0.0.1:{httpd.server_address[1]}")
    httpd.shutdown()
    thread.join()
    httpd.server_close()

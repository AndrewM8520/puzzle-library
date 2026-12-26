#!/usr/bin/env python3
"""The puzzle library: a small web server, a SQLite file and a folder of pictures.

Standard library only, so it runs on Python 3.10 or newer with nothing to install.
Everything it saves is in DATA_DIR (default ./data).

Run:  python3 server.py            (listens on 0.0.0.0:8086)
Env:  PORT, HOST, DATA_DIR, ALLOWED_HOSTS, and ANTHROPIC_API_KEY to have boxes read (see reader.py)
"""

import contextlib
import hashlib
import ipaddress
import json
import math
import os
import re
import signal
import sqlite3
import sys
import threading
import time
import unicodedata
import urllib.parse
import uuid
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import reader

APP_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(APP_DIR, "static")
DATA_DIR = os.path.abspath(os.environ.get("DATA_DIR", os.path.join(APP_DIR, "data")))

MAX_IMAGE_BYTES = 12_000_000
MAX_BODY_BYTES = 64_000
KEEP_BACKUPS = 14  # days
KEEP_REMOVED = 30  # days
DAY = 86400

THEMES = ["Animals", "Art", "Birds", "Cartoons", "Christmas", "Fantasy", "Flowers and gardens", "Food", "Landscape",
          "Maps", "Music and films", "Mystery", "Nostalgia", "People", "Towns and buildings", "Transport"]

# Spelled out because Python's own list depends on the machine. Anything not listed isn't served.
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".webmanifest": "application/manifest+json",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
}
CSP = "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

db_lock = threading.Lock()
_version = {"n": int(time.time() * 1000)}


# --------------------------------------------------------------------------- database

def image_dir():
    return os.path.join(DATA_DIR, "images")


def db_path():
    return os.path.join(DATA_DIR, "library.db")


@contextlib.contextmanager
def connect():
    """Open a connection, commit on success, roll back on error, always close."""
    conn = sqlite3.connect(db_path(), timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db():
    os.makedirs(image_dir(), exist_ok=True)
    with connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS puzzles (
                id           TEXT PRIMARY KEY,
                title        TEXT NOT NULL,
                brand        TEXT NOT NULL DEFAULT '',
                pieces       INTEGER,
                theme        TEXT NOT NULL DEFAULT '',
                shape        TEXT NOT NULL DEFAULT '',   -- standard, panoramic, round or 3d
                finished     TEXT NOT NULL DEFAULT '',   -- 2026-12-25, or blank if nobody remembers
                unfinished   INTEGER NOT NULL DEFAULT 0, -- given up on. `finished` is when it was put away
                rating       INTEGER,                    -- out of 10
                missing      INTEGER,                    -- pieces
                notes        TEXT NOT NULL DEFAULT '',
                link         TEXT NOT NULL DEFAULT '',
                competition  INTEGER NOT NULL DEFAULT 0,
                event        TEXT NOT NULL DEFAULT '',
                seconds      INTEGER,
                team         TEXT NOT NULL DEFAULT '',   -- solo or team
                members      TEXT NOT NULL DEFAULT '',
                photo        TEXT NOT NULL DEFAULT '',   -- as taken, with the box
                box_only     INTEGER NOT NULL DEFAULT 0, -- the photo shows only the box
                picture      TEXT NOT NULL DEFAULT '',   -- cut out and straightened
                thumb        TEXT NOT NULL DEFAULT '',
                corners      TEXT NOT NULL DEFAULT '',   -- where the picture is in the photo
                gaps         TEXT NOT NULL DEFAULT '',   -- where pieces look to be missing
                color        TEXT NOT NULL DEFAULT '',
                extras       TEXT NOT NULL DEFAULT '',   -- other photos: the team, a results page
                to_check     TEXT NOT NULL DEFAULT '',   -- a question about it, until someone answers
                created_at   REAL NOT NULL,
                deleted_at   REAL
            );
            -- Pictures that may not belong to a puzzle: just uploaded, or replaced by a new crop
            CREATE TABLE IF NOT EXISTS spare_images (
                name  TEXT PRIMARY KEY,
                since REAL NOT NULL
            );
            """
        )
        # A library made before there were other photos. Adding a column leaves every row as it is.
        if "extras" not in {row["name"] for row in conn.execute("PRAGMA table_info(puzzles)")}:
            conn.execute("ALTER TABLE puzzles ADD COLUMN extras TEXT NOT NULL DEFAULT ''")


def bump_version():
    """Call this once a change is committed. Any sooner and a phone could fetch the old list under the
    new number, and never know it had missed something."""
    _version["n"] = max(_version["n"] + 1, int(time.time() * 1000))


def row_to_dict(row):
    d = dict(row)
    for key in FLAGS:
        d[key] = bool(d[key])
    for key in ("corners", "gaps", "extras"):
        d[key] = json.loads(d[key]) if d[key] else []
    del d["deleted_at"]
    return d


def list_puzzles():
    version = _version["n"]  # before the list, so a change made meanwhile gets fetched next time
    with connect() as conn:
        rows = conn.execute("SELECT * FROM puzzles WHERE deleted_at IS NULL ORDER BY finished DESC, created_at DESC")
        puzzles = [row_to_dict(r) for r in rows]
        rows = conn.execute("SELECT id, title, thumb, color, deleted_at FROM puzzles WHERE deleted_at IS NOT NULL "
                            "ORDER BY deleted_at DESC")
        removed = [{**dict(r), "days_left": days_left(r["deleted_at"])} for r in rows]
    return {
        "version": version,
        "reading": reader.ready(),
        "themes": known("theme", THEMES),
        "puzzles": puzzles,
        "removed": removed,
    }


def days_left(deleted_at):
    """Until a removed puzzle goes for good."""
    return max(1, math.ceil(KEEP_REMOVED - (time.time() - deleted_at) / DAY))


def known(column, start=()):
    """Names already in use, the usual ones first, so the same brand isn't spelled two ways."""
    with connect() as conn:
        rows = conn.execute(f"SELECT DISTINCT {column} FROM puzzles WHERE deleted_at IS NULL AND {column} != ''")
        used = {r[0] for r in rows}
    return [*start, *sorted(used - set(start))]


def get_puzzle(conn, puzzle_id):
    return conn.execute("SELECT * FROM puzzles WHERE id=?", (puzzle_id,)).fetchone()


# --------------------------------------------------------------------------- validation

class BadRequest(Exception):
    pass


TEXT = {"title": 150, "brand": 60, "theme": 40, "event": 100, "members": 200, "notes": 1000, "link": 2000,
        "to_check": 300}
NUMBERS = {"pieces": (1, 60_000), "rating": (1, 10), "missing": (0, 999), "seconds": (1, 359_999)}
CHOICES = {"shape": ("", "standard", "panoramic", "round", "3d"), "team": ("", "solo", "team")}
SAID = {"pieces": "The number of pieces", "rating": "The rating", "missing": "The number of missing pieces",
        "seconds": "The time in seconds"}
FLAGS = ("unfinished", "competition", "box_only")
IMAGES = ("photo", "picture", "thumb")
MOST_EXTRAS = 12
POINTS = {"corners": 4, "gaps": 200}


def clean_text(key, val):
    val = "" if val is None else val
    if not isinstance(val, str):
        raise BadRequest(f"{key} must be text")
    # Half a character, or one nobody can see, can't have been typed and can't always be saved
    val = "".join(c for c in val if c in "\n\t" or unicodedata.category(c) not in ("Cc", "Cs")).strip()
    if len(val) > TEXT[key]:
        raise BadRequest(f"{key} is too long (max {TEXT[key]} characters)")
    if key == "link" and val and not is_web_page(val):
        raise BadRequest("The link must be a web address that starts with http:// or https://")
    return val


def is_web_page(link):
    try:
        parts = urllib.parse.urlsplit(link)
        return bool(re.fullmatch(r"https?://\S+", link, re.I) and parts.hostname and (parts.port or 1))
    except ValueError:  # brackets that don't match, or a port that can't be one
        return False


def clean_number(key, val):
    if val is None or val == "":
        return None
    low, high = NUMBERS[key]
    if type(val) is not int or not low <= val <= high:
        raise BadRequest(f"{SAID[key]} must be a whole number from {low:,} to {high:,}")
    return val


def clean_date(val):
    val = val or ""
    try:
        # fromisoformat also takes 20261225, which the page can't read, so check it comes back the same
        if val and date.fromisoformat(val).isoformat() != val:
            raise ValueError
    except (TypeError, ValueError):
        raise BadRequest("finished must be a real date like 2026-12-25") from None
    return val


def clean_image(val):
    val = val or ""
    if val and not (isinstance(val, str) and re.fullmatch(r"[0-9a-f]{24}\.jpg", val)
                    and os.path.isfile(os.path.join(image_dir(), val))):
        raise BadRequest("That picture isn't on the server")
    return val


def clean_extras(val):
    if not val:
        return ""
    if not isinstance(val, list) or not all(val):
        raise BadRequest("extras must be a list of pictures")
    if len(val) > MOST_EXTRAS:
        raise BadRequest(f"A puzzle can have up to {MOST_EXTRAS} other photos")
    return json.dumps(list(dict.fromkeys(clean_image(name) for name in val)))


def clean_points(key, val):
    """A list of [x, y] pairs, kept as JSON because nothing ever searches it."""
    if not val:
        return ""
    fine = isinstance(val, list) and len(val) <= POINTS[key] and (key != "corners" or len(val) == 4) and all(
        isinstance(p, list) and len(p) == 2 and all(type(n) in (int, float) and abs(n) < 100_000 for n in p)
        for p in val)
    if not fine:
        raise BadRequest(f"{key} must be a list of points")
    return json.dumps([[round(n, 4) for n in p] for p in val])


def clean_fields(data, partial):
    out = {}
    for key in TEXT:
        if key in data:
            out[key] = clean_text(key, data[key])
    for key in NUMBERS:
        if key in data:
            out[key] = clean_number(key, data[key])
    for key, allowed in CHOICES.items():
        if key in data:
            out[key] = data[key] or ""
            if out[key] not in allowed:
                raise BadRequest(f"{key} must be one of: {', '.join(allowed[1:])}")
    for key in IMAGES:
        if key in data:
            out[key] = clean_image(data[key])
    for key in POINTS:
        if key in data:
            out[key] = clean_points(key, data[key])
    if "extras" in data:
        out["extras"] = clean_extras(data["extras"])
    if "finished" in data:
        out["finished"] = clean_date(data["finished"])
    for key in FLAGS:
        if key in data:
            out[key] = int(bool(data[key]))
    if "color" in data:
        out["color"] = data["color"] or ""
        if out["color"] and not re.fullmatch(r"#[0-9a-f]{6}", str(out["color"])):
            raise BadRequest("color must look like #1a2b3c")
    if not partial:
        out.setdefault("title", "")
    if out.get("title") == "":
        raise BadRequest("Give the puzzle a name")
    return out


# --------------------------------------------------------------------------- actions

def create_puzzle(data):
    fields = clean_fields(data, partial=False)
    row = {"id": uuid.uuid4().hex[:12], "created_at": time.time(), **fields}
    with db_lock, connect() as conn:
        # The names come from the code above, never from the request.
        columns, marks = ", ".join(row), ", ".join("?" * len(row))
        conn.execute(f"INSERT INTO puzzles ({columns}) VALUES ({marks})", tuple(row.values()))
        made = row_to_dict(get_puzzle(conn, row["id"]))
    bump_version()
    return made


def update_puzzle(puzzle_id, data):
    """Edit, remove or restore a puzzle. Returns it, or None if it's gone."""
    changes = clean_fields(data, partial=True)
    if "deleted" in data:
        changes["deleted_at"] = time.time() if data["deleted"] else None
    with db_lock, connect() as conn:
        before = get_puzzle(conn, puzzle_id)
        if not before:
            return None
        if changes:
            columns = ", ".join(f"{name}=?" for name in changes)
            conn.execute(f"UPDATE puzzles SET {columns} WHERE id=?", (*changes.values(), puzzle_id))
            set_aside(conn, set(images_of(before)) - set(images_of(get_puzzle(conn, puzzle_id))))
        after = row_to_dict(get_puzzle(conn, puzzle_id))
    if changes:
        bump_version()
    return after


def save_photo(body):
    """Named after what's in it, so the same photo sent twice is one file, and is recognised."""
    if not body.startswith(b"\xff\xd8\xff"):
        raise BadRequest("Photos have to be sent as JPEG")
    name = hashlib.sha256(body).hexdigest()[:24] + ".jpg"
    path = os.path.join(image_dir(), name)
    # Locked from the start, so the same photo sent twice at once is written once, and tidying up can't
    # take a file away between finding it here and noting that it's wanted.
    with db_lock, connect() as conn:
        if not os.path.exists(path):
            part = f"{path}.{uuid.uuid4().hex[:6]}"
            with open(part, "wb") as f:
                f.write(body)
            os.replace(part, path)
        set_aside(conn, [name])
        used = conn.execute("SELECT id FROM puzzles WHERE photo=? AND deleted_at IS NULL", (name,)).fetchone()
    return {"name": name, "used_by": used["id"] if used else None}


# --------------------------------------------------------------------------- tidying up

def images_of(row):
    return [row[key] for key in IMAGES if row[key]] + json.loads(row["extras"] or "[]")


def set_aside(conn, names):
    conn.executemany("INSERT OR REPLACE INTO spare_images VALUES (?, ?)", [(n, time.time()) for n in names])


def purge_removed():
    """Removing a puzzle only hides it, so it can be undone. A month later it goes for good."""
    with db_lock, connect() as conn:
        cutoff = time.time() - KEEP_REMOVED * DAY
        rows = conn.execute("SELECT * FROM puzzles WHERE deleted_at < ?", (cutoff,)).fetchall()
        for row in rows:
            conn.execute("DELETE FROM puzzles WHERE id=?", (row["id"],))
            set_aside(conn, images_of(row))
    if rows:
        bump_version()


def purge_spare_images():
    """Deletes pictures nobody used within a day. It only ever looks at ones it was told about, so a
    lost or swapped database can't make it think every picture in the folder is rubbish."""
    with db_lock, connect() as conn:
        for row in conn.execute("SELECT name FROM spare_images WHERE since < ?", (time.time() - DAY,)).fetchall():
            name = row["name"]
            conn.execute("DELETE FROM spare_images WHERE name=?", (name,))
            used = "SELECT 1 FROM puzzles WHERE ? IN (photo, picture, thumb) OR instr(extras, ?)"
            if not conn.execute(used, (name, name)).fetchone():
                with contextlib.suppress(OSError):
                    os.remove(os.path.join(image_dir(), name))


def back_up():
    """One copy of the database a day. A plain file copy could catch it half written, so SQLite does it."""
    folder = os.path.join(DATA_DIR, "backups")
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"library-{date.today().isoformat()}.db")
    if not os.path.exists(path):
        copy = sqlite3.connect(path + ".part")
        try:
            with connect() as conn:
                conn.backup(copy)
        finally:
            copy.close()
        os.replace(path + ".part", path)
    copies = sorted(n for n in os.listdir(folder) if re.fullmatch(r"library-\d{4}-\d\d-\d\d\.db", n))
    for old in copies[:-KEEP_BACKUPS]:
        os.remove(os.path.join(folder, old))


def tidy():
    for job in (back_up, purge_removed, purge_spare_images):
        try:
            job()
        except Exception as e:
            print(f"{job.__name__} failed: {e!r}", file=sys.stderr, flush=True)


def tidy_forever():
    while True:
        tidy()
        time.sleep(DAY / 4)


# --------------------------------------------------------------------------- http

def host_allowed(header):
    """Whether the address in the browser's bar is one this server goes by at home.

    There's no login, so without this a website could point its own name at the NAS and have a
    visitor's browser use the library as if it were part of that site (DNS rebinding)."""
    try:
        host = urllib.parse.urlsplit("//" + (header or "")).hostname or ""
    except ValueError:
        return False
    extra = os.environ.get("ALLOWED_HOSTS", "").lower().replace(",", " ").split()
    if "." not in host or host in extra:
        return bool(host)
    if host.endswith((".local", ".lan", ".home", ".internal", ".home.arpa", ".ts.net")):
        return True
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


def from_this_page(origin, host):
    """Browsers say which site a change comes from. Things that aren't browsers don't, and that's fine."""
    return not origin or origin.lower().partition("://")[2] == (host or "").lower()


class Server(ThreadingHTTPServer):
    # Every picture is its own connection, and Python only lets 5 wait. With two phones opening the
    # cupboard together the rest were turned away: boxes with no picture, or no page at all.
    request_queue_size = 128


class Handler(BaseHTTPRequestHandler):
    server_version = "PuzzleLibrary"
    sys_version = ""  # nobody needs to know which Python this is
    timeout = 30  # so a phone that drops off the Wi-Fi mid-request doesn't hold a thread forever

    def log_request(self, code="-", size="-"):
        # Every open page checks for changes every 15 seconds. Log changes and failures, not that.
        if self.command not in ("GET", "HEAD") or int(code) >= 400:
            super().log_request(code, size)

    def respond(self, status, ctype, body, cache="no-store"):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")  # other sites can't show the photos
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, obj, status=200):
        self.respond(status, "application/json", json.dumps(obj).encode())

    def send_error_json(self, status, message):
        self.send_json({"error": message}, status)

    def send_file(self, folder, name, cache):
        ctype = CONTENT_TYPES.get(os.path.splitext(name)[1])
        try:
            with open(os.path.join(folder, name), "rb") as f:
                body = f.read()
        except OSError:
            ctype = None
        if not ctype:
            return self.send_error_json(404, "Not found")
        self.respond(200, ctype, body, cache)

    def read_body(self, ctype, limit):
        """The body, if it's the kind asked for.

        Another website can make a visitor's browser POST a form or plain text here, but it needs our
        permission to send JSON or a JPEG. There's no login, so this check matters."""
        length = self.headers.get("Content-Length", "")
        if not length.isdecimal() or int(length) > limit:
            self.close_connection = True
            raise BadRequest("Too large, or its length is missing")
        body = self.rfile.read(int(length))
        if self.headers.get_content_type() != ctype:
            raise BadRequest(f"Send {ctype}")
        return body

    def read_json(self):
        try:
            data = json.loads(self.read_body("application/json", MAX_BODY_BYTES))
        except (ValueError, RecursionError):
            raise BadRequest("Invalid JSON") from None
        if not isinstance(data, dict):
            raise BadRequest("Expected a JSON object")
        return data

    def read_photo(self):
        return self.read_body("image/jpeg", MAX_IMAGE_BYTES)

    def route(self):
        path = urllib.parse.urlsplit(self.path).path
        method = "GET" if self.command == "HEAD" else self.command
        name = os.path.basename(path)  # both folders are flat, so "../" has nowhere to go
        try:
            if not host_allowed(self.headers.get("Host")):
                self.send_error_json(403, "To use this address, add it to ALLOWED_HOSTS")
            elif method != "GET" and not from_this_page(self.headers.get("Origin"), self.headers.get("Host")):
                self.send_error_json(403, "Changes can only be made from the library's own page")
            elif path.startswith("/api/"):
                self.api(method, path)
            elif method != "GET":
                self.send_error_json(405, "Method not allowed")
            elif path.startswith("/images/"):
                self.send_file(image_dir(), name, "public, max-age=31536000, immutable")
            else:
                self.send_file(STATIC_DIR, name or "index.html", "no-cache")
        except BadRequest as e:
            self.send_error_json(400, str(e))
        except reader.CantRead as e:
            self.send_error_json(502, str(e))
        except Exception as e:
            self.log_error("error: %r", e)
            self.send_error_json(500, "Something went wrong on the server")

    def api(self, method, path):
        match method, path.strip("/").split("/")[1:]:
            case "GET", ["puzzles"]:
                self.send_json(list_puzzles())
            case "POST", ["puzzles"]:
                self.send_json(create_puzzle(self.read_json()), 201)
            case "PATCH", ["puzzles", puzzle_id]:
                self.send_puzzle(update_puzzle(puzzle_id, self.read_json()))
            case "DELETE", ["puzzles", puzzle_id]:
                self.send_puzzle(update_puzzle(puzzle_id, {"deleted": True}))
            case "POST", ["photos"]:
                self.send_json(save_photo(self.read_photo()), 201)
            case "POST", ["read"]:
                self.send_json(reader.read_box(self.read_photo(), known("brand"), known("theme", THEMES)))
            case "POST", ["link"]:
                fields = clean_fields(self.read_json(), partial=False)
                self.send_json({"link": reader.find_link(fields["title"], fields.get("brand"), fields.get("pieces"))})
            case "GET", ["version"]:
                self.send_json({"version": _version["n"]})
            case _:
                self.send_error_json(404, "Not found")

    def send_puzzle(self, puzzle):
        if puzzle:
            self.send_json(puzzle)
        else:
            self.send_error_json(404, "That puzzle is gone")

    do_GET = do_HEAD = do_POST = do_PATCH = do_DELETE = route


def make_server(host, port):
    init_db()
    return Server((host, port), Handler)


def main():
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8086"))
    httpd = make_server(host, port)
    threading.Thread(target=tidy_forever, daemon=True).start()
    # In a container this is process 1, which ignores SIGTERM unless told otherwise,
    # so every stop would wait 10 seconds and then be killed.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    print(f"{datetime.now():%Y-%m-%d %H:%M} Puzzle library running on http://{host}:{port}  (data in {DATA_DIR}, "
          f"{'reading boxes with ' + reader.READ_MODEL if reader.ready() else 'no API key, so boxes are not read'})",
          flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

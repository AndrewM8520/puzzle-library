import os
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import jpeg

import server

DAY = 86400
FULL = {
    "title": "Snowy village", "brand": "Ravensburger", "pieces": 1000, "theme": "Christmas", "shape": "standard",
    "finished": "2025-12-27", "rating": 9, "missing": 1, "notes": "Our Christmas puzzle",
    "link": "https://example.com/p/1", "competition": True, "event": "Winter pairs", "seconds": 7325,
    "team": "team", "members": "Jan, Sue", "corners": [[0, 0], [9, 0], [9, 9], [0, 9]], "gaps": [[0.25, 0.5]],
    "unfinished": True, "box_only": True, "color": "#2b3a80", "to_check": "Is one piece missing?",
}


# ------------------------------------------------------------------ puzzles

def test_everything_about_a_puzzle_is_kept(client):
    made = client.add(**FULL)
    assert {key: made[key] for key in FULL} == FULL
    assert client.puzzles() == [made]


def test_a_name_is_all_it_needs(client):
    made = client.add("  Beach boxes  ")
    assert (made["title"], made["pieces"], made["finished"]) == ("Beach boxes", None, "")
    assert not any(made[flag] for flag in server.FLAGS)
    assert client.call("POST", "/api/puzzles", {"brand": "Holdson"}) == (400, {"error": "Give the puzzle a name"})


def test_newest_first(client):
    client.add("Old", finished="2020-01-01")
    client.add("Nobody remembers when")
    client.add("New", finished="2026-01-01")
    assert [p["title"] for p in client.puzzles()] == ["New", "Old", "Nobody remembers when"]


def test_editing_changes_only_what_was_sent(client):
    made = client.add(**FULL)
    status, after = client.patch(made, rating=4, missing=None)
    assert status == 200
    assert after == made | {"rating": 4, "missing": None}


@pytest.mark.parametrize("field, value", [
    ("title", ""), ("title", "x" * 151), ("title", 5), ("brand", ["a"]),
    ("pieces", 0), ("pieces", "1000"), ("pieces", True), ("pieces", 10.5), ("rating", 11), ("missing", -1),
    ("seconds", 0), ("shape", "triangle"), ("team", "both"),
    ("finished", "2026-02-30"), ("finished", "20260101"), ("finished", 5),
    ("link", "javascript:alert(1)"), ("link", "https://a b"), ("link", "http://?"), ("link", "https://a:99999999/"),
    ("link", "http://[a"), ("color", "red"), ("color", 7),
    ("photo", "../library.db"), ("photo", "a" * 24 + ".jpg"), ("photo", 3),
    ("corners", [[0, 0], [1, 1]]), ("corners", "all of it"), ("gaps", [[0.5]]), ("gaps", [["a", "b"]]),
])
def test_nonsense_is_refused(client, field, value):
    made = client.add("Lake")
    status, answer = client.patch(made, **{field: value})
    assert status == 400 and answer["error"]
    assert client.puzzles() == [made]


def test_removing_can_be_undone(client):
    made = client.add("Lake")
    assert client.call("DELETE", f"/api/puzzles/{made['id']}")[0] == 200
    assert client.puzzles() == []
    assert client.patch(made, deleted=False) == (200, made)
    assert client.puzzles() == [made]


def test_removed_puzzles_are_listed_until_put_back(client):
    client.add("Harbour")
    made = client.add("Lake", color="#2b3a80")
    client.patch(made, deleted=True)
    with server.connect() as conn:
        conn.execute("UPDATE puzzles SET deleted_at=? WHERE id=?", (time.time() - 2.5 * DAY, made["id"]))
    [removed] = client.call("GET", "/api/puzzles")[1]["removed"]
    assert (removed["title"], removed["color"], removed["days_left"]) == ("Lake", "#2b3a80", 28)
    client.patch(made, deleted=False)
    assert client.call("GET", "/api/puzzles")[1]["removed"] == []


def test_characters_nobody_can_see_are_left_out(client):
    made = client.add("Lake\x00 at\ud800 noon", notes="One\nTwo")
    assert (made["title"], made["notes"]) == ("Lake at noon", "One\nTwo")


def test_json_nobody_would_send_is_refused(client):
    status, _, _ = client.raw("POST", "/api/puzzles", b"[" * 60_000, {"Content-Type": "application/json"})
    assert status == 400


def test_a_puzzle_that_is_not_there(client):
    assert client.patch({"id": "nope"}, title="x") == (404, {"error": "That puzzle is gone"})


def test_themes_include_her_own(client):
    client.add("A", theme="Trains")
    client.add("B", theme="Maps")
    themes = client.call("GET", "/api/puzzles")[1]["themes"]
    assert themes == [*server.THEMES, "Trains"]


def test_the_version_moves_when_something_changes(client):
    before = client.call("GET", "/api/version")[1]["version"]
    assert client.call("GET", "/api/version")[1]["version"] == before
    client.add("Lake")
    assert client.call("GET", "/api/version")[1]["version"] > before


def test_saving_without_a_change_does_not_make_every_phone_reload(client):
    made = client.add("Lake")
    before = client.call("GET", "/api/version")[1]["version"]
    client.patch(made)
    assert client.call("GET", "/api/version")[1]["version"] == before


def test_a_phone_never_has_an_old_list_under_a_new_number(client, monkeypatch):
    """The number has to move after the change is saved, and be read before the list is."""
    bump, seen = server.bump_version, []

    def look_then_bump():
        with server.connect() as conn:
            seen.append(conn.execute("SELECT count(*) FROM puzzles").fetchone()[0])
        bump()
    monkeypatch.setattr(server, "bump_version", look_then_bump)
    client.add("Lake")
    assert seen == [1]

    before = server._version["n"]
    monkeypatch.setattr(server, "row_to_dict", lambda row: bump() or dict(row))  # a change while it's being listed
    assert server.list_puzzles()["version"] == before


# ------------------------------------------------------------------ photos

def test_a_photo_can_be_used_and_seen(client):
    status, sent = client.upload(jpeg())
    assert (status, sent["used_by"]) == (201, None)
    made = client.add("Lake", photo=sent["name"], thumb=sent["name"])
    status, headers, body = client.raw("GET", f"/images/{made['photo']}")
    assert (status, headers["Content-Type"], body) == (200, "image/jpeg", jpeg())
    assert "immutable" in headers["Cache-Control"]


def test_the_same_photo_twice_is_noticed(client):
    name = client.upload(jpeg())[1]["name"]
    made = client.add("Lake", photo=name)
    assert client.upload(jpeg())[1] == {"name": name, "used_by": made["id"]}
    assert client.upload(jpeg(extra=b"other"))[1]["used_by"] is None


def upload_some(client, how_many):
    return [client.upload(jpeg(extra=b"other" + bytes([n])))[1]["name"] for n in range(how_many)]


def test_the_same_photo_many_times_at_once_is_one_file(client):
    with ThreadPoolExecutor(8) as pool:
        sent = list(pool.map(client.upload, [jpeg(extra=b"at once")] * 40))
    assert {status for status, _ in sent} == {201}
    assert os.listdir(server.image_dir()) == [sent[0][1]["name"]]


def test_a_puzzle_can_have_other_photos(client):
    team, results = upload_some(client, 2)
    made = client.add("Lake", extras=[team, results, team])
    assert made["extras"] == [team, results]
    assert client.patch(made, rating=9)[1]["extras"] == [team, results]
    assert client.patch(made, extras=[results])[1]["extras"] == [results]
    assert client.patch(made, extras=[])[1]["extras"] == []


@pytest.mark.parametrize("extras", [
    "photo.jpg", {"a": 1}, ["../library.db"], ["a" * 24 + ".jpg"], [""], [None], [5], [["a"]]])
def test_other_photos_have_to_be_on_the_server(client, extras):
    status, answer = client.call("POST", "/api/puzzles", {"title": "Lake", "extras": extras})
    assert status == 400 and answer["error"]
    assert client.puzzles() == []


def test_there_is_a_limit_to_other_photos(client):
    names = upload_some(client, server.MOST_EXTRAS + 1)
    assert client.call("POST", "/api/puzzles", {"title": "Lake", "extras": names})[0] == 400
    assert len(client.add("Lake", extras=names[1:])["extras"]) == server.MOST_EXTRAS


def test_only_jpegs_are_kept(client):
    assert client.upload(b"<script>alert(1)</script>") == (400, {"error": "Photos have to be sent as JPEG"})
    assert os.listdir(server.image_dir()) == []


def test_a_huge_photo_is_refused_before_it_is_read(client):
    status, _, _ = client.raw("POST", "/api/photos", b"x", {"Content-Type": "image/jpeg", "Content-Length": "99999999"})
    assert status == 400


# ------------------------------------------------------------------ tidying up

def age(name, days):
    with server.connect() as conn:
        conn.execute("UPDATE spare_images SET since=? WHERE name=?", (time.time() - days * DAY, name))


def test_photos_nobody_used_are_cleared_after_a_day(client):
    used, unused, fresh = (client.upload(jpeg(extra=bytes([n])))[1]["name"] for n in range(3))
    client.add("Lake", photo=used)
    age(used, 2)
    age(unused, 2)
    server.tidy()
    assert sorted(n for n in os.listdir(server.image_dir())) == sorted([used, fresh])


def test_other_photos_are_kept_until_they_are_taken_off(client):
    team, results = upload_some(client, 2)
    made = client.add("Lake", extras=[team, results])
    for name in (team, results):
        age(name, 2)
    server.tidy()
    assert sorted(os.listdir(server.image_dir())) == sorted([team, results])
    client.patch(made, extras=[results])
    age(team, 2)
    server.tidy()
    assert os.listdir(server.image_dir()) == [results]


def test_an_older_library_is_brought_up_to_date(client):
    made = client.add(**FULL)
    with server.connect() as conn:
        conn.execute("ALTER TABLE puzzles DROP COLUMN extras")  # as it was before there were other photos
    server.init_db()
    server.init_db()
    assert client.puzzles() == [made]
    [team] = upload_some(client, 1)
    assert client.patch(made, extras=[team]) == (200, made | {"extras": [team]})


def test_an_old_crop_goes_once_it_is_replaced(client):
    first, second = (client.upload(jpeg(extra=bytes([n])))[1]["name"] for n in range(2))
    made = client.add("Lake", picture=first)
    age(first, 2)
    server.tidy()
    client.patch(made, picture=second)
    age(first, 2)
    server.tidy()
    assert os.listdir(server.image_dir()) == [second]


def test_pictures_it_was_never_told_about_are_left_alone(client):
    stray = os.path.join(server.image_dir(), "c" * 24 + ".jpg")
    with open(stray, "wb") as f:
        f.write(jpeg())
    os.utime(stray, (0, 0))
    server.tidy()
    assert os.path.exists(stray)


def test_removed_puzzles_go_for_good_after_a_month(client):
    name = client.upload(jpeg())[1]["name"]
    [team] = upload_some(client, 1)
    old = client.add("Old", photo=name, extras=[team])
    recent = client.add("Recent")
    for puzzle, days in ((old, 31), (recent, 29)):
        client.patch(puzzle, deleted=True)
        with server.connect() as conn:
            conn.execute("UPDATE puzzles SET deleted_at=? WHERE id=?", (time.time() - days * DAY, puzzle["id"]))
    server.tidy()
    assert client.patch(old, deleted=False)[0] == 404
    assert client.patch(recent, deleted=False)[0] == 200
    age(name, 2)
    age(team, 2)
    server.tidy()
    assert os.listdir(server.image_dir()) == []


def test_a_backup_a_day_and_two_weeks_of_them(client):
    client.add("Lake")
    folder = os.path.join(server.DATA_DIR, "backups")
    os.makedirs(folder)
    for day in range(1, 21):
        open(os.path.join(folder, f"library-2020-01-{day:02}.db"), "w").close()
    server.tidy()
    server.tidy()
    kept = sorted(os.listdir(folder))
    assert len(kept) == 14
    copy = sqlite3.connect(os.path.join(folder, kept[-1]))
    assert copy.execute("SELECT title FROM puzzles").fetchall() == [("Lake",)]
    copy.close()


# ------------------------------------------------------------------ keeping others out

def test_other_websites_cannot_add_or_upload(client):
    form = {"Content-Type": "text/plain"}
    assert client.raw("POST", "/api/puzzles", b'{"title": "x"}', form)[0] == 400
    assert client.raw("POST", "/api/photos", jpeg(), form)[0] == 400
    assert client.raw("POST", "/api/read", jpeg(), form)[0] == 400
    assert client.puzzles() == []


@pytest.mark.parametrize("host, fine", [
    ("192.168.1.20:8086", True), ("100.101.102.103:8086", True), ("[fd7a::1]:8086", True), ("localhost:8086", True),
    ("truenas", True), ("truenas.local:8086", True), ("truenas.tail1234.ts.net", True), ("puzzles.example.com", True),
    ("evil.example.net", False), ("192.168.1.20.evil.com", False), ("", False), ("[bad", False),
])
def test_only_answers_to_its_own_addresses(client, monkeypatch, host, fine):
    monkeypatch.setenv("ALLOWED_HOSTS", "other.test, puzzles.example.com")
    assert client.raw("GET", "/api/version", headers={"Host": host})[0] == (200 if fine else 403)


@pytest.mark.parametrize("origin, fine", [
    (None, True), ("http://localhost:8086", True), ("https://LOCALHOST:8086", True),
    ("http://evil.example.net", False), ("http://localhost:9000", False), ("null", False),
])
def test_changes_only_come_from_its_own_page(client, origin, fine):
    headers = {"Host": "localhost:8086", "Content-Type": "application/json"} | ({"Origin": origin} if origin else {})
    assert client.raw("POST", "/api/puzzles", b'{"title": "Lake"}', headers)[0] == (201 if fine else 403)
    assert len(client.puzzles()) == fine


def test_a_crowd_of_phones_is_let_in(client):
    """Python's own limit is 5 at once, which is fewer than one screen of boxes."""
    assert server.Server.request_queue_size >= 100


def test_it_does_not_say_which_python_it_runs_on(client):
    assert "Python" not in client.raw("GET", "/")[1]["Server"]


def test_only_its_own_files_are_served(client):
    status, headers, _ = client.raw("GET", "/")
    assert status == 200 and "default-src 'self'" in headers["Content-Security-Policy"]
    for path in ("/../server.py", "/images/..%2Flibrary.db", "/images/../library.db", "/server.py", "/api/nope"):
        assert client.raw("GET", path)[0] == 404

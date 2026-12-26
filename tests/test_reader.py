import io
import json
import urllib.error

import pytest
from conftest import jpeg

import reader


class FakeClaude:
    """Stands in for the API: hands out the replies it's given and remembers what it was asked."""

    def __init__(self, *replies):
        self.replies = list(replies)
        self.asked = []

    def __call__(self, request, timeout):
        self.asked.append((dict(request.header_items()), json.loads(request.data)))
        reply = self.replies.pop(0)
        if isinstance(reply, int):
            raise urllib.error.HTTPError(reader.API, reply, "", {}, io.BytesIO(b'{"error": {}}'))
        if isinstance(reply, Exception):
            raise reply
        return io.BytesIO(json.dumps(reply).encode())


@pytest.fixture
def claude(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setattr(reader.time, "sleep", lambda seconds: None)

    def answer_with(*replies):
        fake = FakeClaude(*replies)
        monkeypatch.setattr(reader.urllib.request, "urlopen", fake)
        return fake
    return answer_with


def says(text, stop_reason="end_turn", *extra):
    # Thinking comes first and is blank, which is how the API sends it
    return {"stop_reason": stop_reason, "usage": {}, "content": [
        {"type": "thinking", "thinking": "", "signature": "x"}, *extra, {"type": "text", "text": text}]}


def box(**changes):
    """What Claude sends back for a photo of a finished puzzle with one gap in it."""
    corners = {"top_left": {"x": 1, "y": 2}, "top_right": {"x": 30, "y": 3},
               "bottom_right": {"x": 31, "y": 28}, "bottom_left": {"x": 2, "y": 27}}
    return says(json.dumps({"shows": "finished", "title": " Beach boxes ", "title_printed": True,
                            "brand": "Blue Opal", "pieces": 1000,
                            "theme": "Landscape", "top_faces": "top", "corners": corners,
                            "gaps": [{"x": 9, "y": 8}]} | changes))


THEMES = ["Animals", "Landscape"]


def test_reads_a_box(claude):
    fake = claude(box())
    assert reader.read_box(jpeg(40, 30), ["Holdson"], THEMES) == {
        "shows": "finished", "title": "Beach boxes", "title_printed": True, "brand": "Blue Opal", "pieces": 1000,
        "theme": "Landscape",
        "corners": [[1, 2], [30, 3], [31, 28], [2, 27]], "gaps": [[9, 8]]}
    headers, body = fake.asked[0]
    assert headers["X-api-key"] == "test-key"
    image, text = body["messages"][0]["content"]
    assert image["transformations"] == {"oversized_image": "error"}
    assert "40 by 30 pixels" in text["text"] and "Holdson" in text["text"]
    assert body["output_config"]["format"]["schema"]["properties"]["theme"]["enum"] == THEMES


@pytest.mark.parametrize("faces, first", [("right", [30, 3]), ("bottom", [31, 28]), ("left", [2, 27])])
def test_a_sideways_photo_starts_from_the_pictures_own_top_left(claude, faces, first):
    claude(box(top_faces=faces))
    assert reader.read_box(jpeg(), [], THEMES)["corners"][0] == first


@pytest.mark.parametrize("shows", ["unfinished", "box"])
def test_only_a_finished_puzzle_can_have_gaps(claude, shows):
    claude(box(shows=shows))
    found = reader.read_box(jpeg(), [], THEMES)
    assert (found["shows"], found["gaps"]) == (shows, [])


def test_no_number_on_the_box(claude):
    claude(box(pieces=0))
    assert reader.read_box(jpeg(), [], THEMES)["pieces"] is None


@pytest.mark.parametrize("reply", [
    says("", "refusal"), says('{"title": "Bea', "max_tokens"), says("{}", "schema_enforcement_failed"), says("{}"),
    says("not JSON")])
def test_an_answer_it_cannot_use(claude, reply):
    claude(reply)
    with pytest.raises(reader.CantRead, match="couldn't read"):
        reader.read_box(jpeg(), [], THEMES)


@pytest.mark.parametrize("reply, message, tries", [
    (401, "key isn't working", 1), (402, "credit has run out", 1), (400, "couldn't take that photo", 1),
    (429, "isn't answering", 3), (529, "isn't answering", 3), (TimeoutError(), "isn't answering", 3)])
def test_when_claude_says_no(claude, reply, message, tries):
    fake = claude(*[reply] * tries)
    with pytest.raises(reader.CantRead, match=message):
        reader.read_box(jpeg(), [], THEMES)
    assert len(fake.asked) == tries


def test_a_busy_moment_is_tried_again(claude):
    fake = claude(529, box())
    assert reader.read_box(jpeg(), [], THEMES)["title"] == "Beach boxes"
    assert len(fake.asked) == 2


def test_it_gives_up_before_the_phone_does(claude, monkeypatch):
    clock = iter([0, 0, 46, 46])  # the first try takes 46 of the 50 seconds
    monkeypatch.setattr(reader.time, "monotonic", lambda: next(clock))
    fake = claude(TimeoutError(), box())
    with pytest.raises(reader.CantRead, match="isn't answering"):
        reader.read_box(jpeg(), [], THEMES)
    assert len(fake.asked) == 1


def test_nothing_is_sent_without_a_key(claude, monkeypatch):
    fake = claude()
    monkeypatch.delenv("ANTHROPIC_API_KEY")
    with pytest.raises(reader.CantRead, match="isn't set up"):
        reader.read_box(jpeg(), [], THEMES)
    assert fake.asked == []


def test_a_damaged_photo(claude):
    claude()
    with pytest.raises(reader.CantRead, match="damaged"):
        reader.read_box(b"\xff\xd8\xff\xe0\0\x10oops", [], THEMES)


# ------------------------------------------------------------------ links

def results(*urls):
    return {"type": "web_search_tool_result", "tool_use_id": "1",
            "content": [{"type": "web_search_result", "url": u, "title": "t"} for u in urls]}


def test_finds_a_link(claude):
    url = "https://example.com/beach-boxes"
    fake = claude(says(f"This is the one.\n{url}", "end_turn", results("https://example.com/other", url)))
    assert reader.find_link("Beach boxes", "Blue Opal", 1000) == url
    assert "Blue Opal Beach boxes 1000 pieces" in fake.asked[0][1]["messages"][0]["content"]


@pytest.mark.parametrize("text", ["NONE", "", "https://made-up.example.com/beach-boxes", "javascript:alert(1)"])
def test_only_links_the_search_returned(claude, text):
    claude(says(text, "end_turn", results("https://example.com/other", "javascript:alert(1)")))
    assert reader.find_link("Beach boxes", "", None) == ""


def test_a_long_search_carries_on(claude):
    url = "https://example.com/a"
    paused = says("", "pause_turn", results(url))
    fake = claude(paused, says(url))
    assert reader.find_link("Beach boxes", "", None) == url
    assert fake.asked[1][1]["messages"][1] == {"role": "assistant", "content": paused["content"]}


def test_a_search_that_failed(claude):
    claude(says("NONE", "end_turn", {"type": "web_search_tool_result", "tool_use_id": "1",
                                     "content": {"type": "web_search_tool_result_error", "error_code": "unavailable"}}))
    assert reader.find_link("Beach boxes", "", None) == ""


# ------------------------------------------------------------------ through the server

def test_the_page_asks_through_the_server(client, monkeypatch):
    assert client.call("GET", "/api/puzzles")[1]["reading"] is False
    status, answer = client.upload(jpeg(), "/api/read")
    assert (status, answer["error"]) == (502, "Reading boxes isn't set up, so type the details in")
    client.add("Lake", brand="Holdson", theme="Trains")
    monkeypatch.setattr(reader, "read_box", lambda photo, brands, themes: [len(photo), brands, themes[-1]])
    assert client.upload(jpeg(), "/api/read") == (200, [len(jpeg()), ["Holdson"], "Trains"])
    monkeypatch.setattr(reader, "find_link", lambda *about: about)
    assert client.call("POST", "/api/link", {"title": "Lake", "pieces": 500}) == (
        200, {"link": ["Lake", None, 500]})

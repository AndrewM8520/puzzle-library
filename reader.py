"""Asks Claude what's written on a puzzle's box, and to find the puzzle online.

Both are optional. Without ANTHROPIC_API_KEY the page leaves the details to be typed in.
Plain HTTPS requests instead of Anthropic's package, so the app still has nothing to install.
"""

import base64
import json
import os
import re
import struct
import sys
import time
import urllib.error
import urllib.request

API = "https://api.anthropic.com/v1/messages"
# Small writing, often sideways, is worth the better model at a cent or two a photo.
# Picking a page out of search results isn't.
READ_MODEL = os.environ.get("READ_MODEL") or "claude-sonnet-5-6"
LINK_MODEL = os.environ.get("LINK_MODEL") or "claude-haiku-5-5"
TRIES = 3
LIMIT = 50  # seconds for everything, tries included. An iPhone gives up on a page's request after 60.


class CantRead(Exception):
    """Carries a message for the person holding the phone."""


def ready():
    return bool(os.environ.get("ANTHROPIC_API_KEY", "").strip())


# --------------------------------------------------------------------------- talking to Claude

def ask(body, until):
    """Send one request and return the reply, trying again if Claude is only busy and there's time."""
    if not ready():
        raise CantRead("Reading boxes isn't set up, so type the details in")
    request = urllib.request.Request(API, data=json.dumps(body).encode(), headers={
        "Content-Type": "application/json",
        "anthropic-version": "2026-10-21",
        "x-api-key": os.environ["ANTHROPIC_API_KEY"].strip(),
    })
    for attempt in range(1, TRIES + 1):
        try:
            with urllib.request.urlopen(request, timeout=max(1, until - time.monotonic())) as response:
                reply = json.load(response)
            break
        except urllib.error.HTTPError as e:
            log(f"Claude answered {e.code}: {e.read(500).decode(errors='replace')}")
            if e.code in (401, 403):
                raise CantRead("The Claude key isn't working. Type the details in for now") from None
            if e.code == 402:
                raise CantRead("The Claude credit has run out. Type the details in for now") from None
            if e.code < 500 and e.code != 429:
                raise CantRead("Claude couldn't take that photo. Type the details in for now") from None
        except (OSError, ValueError) as e:
            log(f"Couldn't reach Claude: {e!r}")
        pause = 2 ** attempt
        if attempt == TRIES or time.monotonic() + pause > until - 5:  # too little left to be worth it
            raise CantRead("Claude isn't answering. Type the details in, or try again later")
        time.sleep(pause)
    used = reply.get("usage", {})
    log(f"{reply.get('model')}: {used.get('input_tokens')} tokens in, {used.get('output_tokens')} out")
    return reply


def text_of(reply):
    """What Claude wrote. A reply can start with its thinking, so go by type and not by position."""
    return "".join(b["text"] for b in reply["content"] if b["type"] == "text")


def log(message):
    print(message, file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- reading a box

PROMPT = """This photo ({width} by {height} pixels) is for a record of jigsaw puzzles someone has done. It \
usually shows the finished puzzle on a wooden board or tray, with its box beside it or resting on its edge. \
Sometimes there's only the box. It was often taken sideways, so the writing on the box may run up or down \
the photo.

- shows: "finished" if the puzzle is put together, even with a few pieces missing. "unfinished" if large \
parts of it aren't put together. "box" if there's only the box.

From the box:
- title: the puzzle's name, in ordinary capitals. Leave out the brand, the range and the number of pieces. If \
no name is printed on the box, describe the picture in two to five plain words instead.
- title_printed: whether that name is really printed on the box.
- brand: who made it. If it's one of these, spell it the same way: {brands}. Blank if you can't see it.
- pieces: the number printed on the box. 0 if you can't see it. Never estimate it.

From the picture:
- theme: the one that suits it best.
- top_faces: which side of the photo the top of the finished picture faces. A picture that's the right way up \
faces "top".
- corners: the four corners of the puzzle itself, not of the box and not of the board, in pixels of this \
photo, named by where they are in the photo. If the box covers a corner, say where it would be. If there's \
only the box, give the corners of the picture on its lid instead.
- gaps: the middle of each place where a piece is missing and the board shows through, in pixels of this \
photo. Look over the whole puzzle for them. Piece shapes printed in the picture don't count. Leave it empty \
if there are none, or if the puzzle is unfinished or there's only the box."""

SHOWS = ["finished", "unfinished", "box"]

SIDES = ["top", "right", "bottom", "left"]
CORNERS = ["top_left", "top_right", "bottom_right", "bottom_left"]


def read_box(jpeg, brands, themes):
    """What the photo shows, the title, brand, pieces and theme, and where the puzzle is in it.

    The page sends the photo at a size Claude won't shrink, so the places match its pixels."""
    width, height = jpeg_size(jpeg)
    point = {"type": "object", "properties": {"x": {"type": "integer"}, "y": {"type": "integer"}},
             "required": ["x", "y"], "additionalProperties": False}
    answer = {
        "shows": {"type": "string", "enum": SHOWS},
        "title": {"type": "string"},
        "title_printed": {"type": "boolean"},
        "brand": {"type": "string"},
        "pieces": {"type": "integer"},
        "theme": {"type": "string", "enum": themes},
        "top_faces": {"type": "string", "enum": SIDES},
        "corners": {"type": "object", "properties": dict.fromkeys(CORNERS, point),
                    "required": CORNERS, "additionalProperties": False},
        "gaps": {"type": "array", "items": point},
    }
    reply = ask({
        "model": READ_MODEL,
        "max_tokens": 6000,  # its thinking counts towards this
        "output_config": {
            "effort": "low",
            "format": {"type": "json_schema", "schema": {
                "type": "object", "properties": answer, "required": list(answer), "additionalProperties": False}},
        },
        "messages": [{"role": "user", "content": [
            {"type": "image",
             "source": {"type": "base64", "media_type": "image/jpeg", "data": base64.b64encode(jpeg).decode()},
             "transformations": {"oversized_image": "error"}},
            {"type": "text", "text": PROMPT.format(
                width=width, height=height, brands=", ".join(brands) or "(none yet)")},
        ]}],
    }, time.monotonic() + LIMIT)
    try:
        if reply["stop_reason"] != "end_turn":
            raise ValueError(reply["stop_reason"])
        found = json.loads(text_of(reply))
        corners = [[found["corners"][c]["x"], found["corners"][c]["y"]] for c in CORNERS]
        turn = SIDES.index(found["top_faces"])
        return {
            "shows": found["shows"],
            "title": found["title"].strip()[:150],
            "title_printed": found["title_printed"],
            "brand": found["brand"].strip()[:60],
            "pieces": found["pieces"] if 0 < found["pieces"] <= 60_000 else None,
            "theme": found["theme"],
            # Starting from the corner that's the picture's own top left
            "corners": corners[turn:] + corners[:turn],
            "gaps": [[g["x"], g["y"]] for g in found["gaps"]] if found["shows"] == "finished" else [],
        }
    except (KeyError, TypeError, ValueError) as e:
        log(f"Couldn't use Claude's answer: {e!r}")
        raise CantRead("Claude couldn't read that one. Type the details in") from None


def jpeg_size(jpeg):
    """Width and height, from the marker that starts the image itself."""
    at = 2
    while at + 9 < len(jpeg) and jpeg[at] == 0xFF:
        marker, length = jpeg[at + 1], struct.unpack(">H", jpeg[at + 2:at + 4])[0]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", jpeg[at + 5:at + 9])
            return width, height
        at += 2 + length
    raise CantRead("That photo is damaged. Try another one")


# --------------------------------------------------------------------------- finding it online

def find_link(title, brand, pieces):
    """A web page about this exact puzzle, or "" if there isn't a clear one."""
    name = " ".join(filter(None, [brand, title, f"{pieces} pieces" if pieces else ""]))
    body = {
        "model": LINK_MODEL,
        "max_tokens": 4000,
        "output_config": {"effort": "low"},
        # "direct" gets plain results. Otherwise Claude writes code to sift them, which is more than this needs.
        "tools": [{"type": "web_search_20260318", "name": "web_search", "max_uses": 2, "allowed_callers": ["direct"]}],
        "messages": [{"role": "user", "content":
                      f"Search the web for this jigsaw puzzle: {name}\n\n"
                      "Find one page about this exact puzzle: the maker's own page if there is one, otherwise a shop "
                      "or a puzzle database. Finish with only that page's address on the last line, or with NONE if "
                      "no result is clearly this puzzle."}],
    }
    found = set()
    until = time.monotonic() + LIMIT
    for _ in range(3):
        reply = ask(body, until)
        for block in reply["content"]:
            if block["type"] == "web_search_tool_result" and isinstance(block["content"], list):
                found.update(r["url"] for r in block["content"] if r.get("type") == "web_search_result")
        if reply["stop_reason"] != "pause_turn":
            break
        # A long search stops part way. Sending it back as it is carries on from there.
        body["messages"].append({"role": "assistant", "content": reply["content"]})
    lines = text_of(reply).split()
    link = lines[-1].strip("<>()[].,*`\"'") if lines else ""
    # Only an address the search really returned, never one Claude has put together itself
    return link if link in found and re.match(r"https?://", link) else ""

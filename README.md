# puzzle-library

[![CI](https://github.com/AndrewM8520/puzzle-library/actions/workflows/ci.yml/badge.svg)](https://github.com/AndrewM8520/puzzle-library/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

A cupboard of every jigsaw puzzle my mum has finished, on her phone's home
screen. She takes one photo and it fills in most of the rest. It runs on my home
NAS, in plain Python with nothing to install.

![The cupboard, adding a puzzle, and one puzzle's details, with made-up puzzles](docs/images/screens.png)

## Why

Mum does a puzzle or two a week and takes a photo of each one next to its box.
The photos were scattered through years of camera roll, so there was no easy way to
check whether she'd already done one, or how she went in a competition.

## How it works

- **Add a photo** and it cuts out the puzzle, straightens it and turns it the right way
  up. The name, brand, pieces and theme are read off the box, and the date comes from
  the photo. She checks it, fixes anything wrong and saves. What she seldom needs is tucked
  away under "More details".
- **Every puzzle is a box on a shelf**, in its own colour, with bigger boxes for bigger
  puzzles. Arrange them by brand, theme, year, pieces, rating or A to Z.
- **"Have I done this one?"** searches everything, for standing in a shop with a box in
  your hand. If nothing matches it looks for near misses, so a spelling mistake doesn't turn
  into a second copy.
- **Rating one is a single tap**, out of 10, under its picture.
- **Missing pieces** get circled on the picture if it spots any.
- **Competition puzzles** have their own section, with times, solo or team, and who was on it.
- **More photos** can be kept with a puzzle, like the team or a screenshot of the results. They
  sit behind a button on its page, so the shelf only ever shows the puzzle.
- **The ones that beat her** can stay too, marked "Never finished" and left out of the totals.

An iPad gets longer shelves, and the photo beside the details:

![The cupboard on an iPad](docs/images/ipad.png)

```mermaid
flowchart LR
    P[Phone or iPad<br/>cuts out and straightens the picture] <--> S[server.py]
    S <--> DB[(SQLite file<br/>and saved pictures)]
    S --> R[reader.py]
    R -. optional .-> C[Claude API]
```

| File | What's in it |
|---|---|
| `server.py` | The web server and the library |
| `reader.py` | Asks Claude to read the box, and to find the puzzle online |
| `static/app.js` | The page itself |
| `static/photo.js` | Straightening, the photo's date and the missing pieces check |
| `static/shelves.js` | Which puzzle goes on which shelf |
| `compose.yaml` | How it runs on TrueNAS |

## Getting started

You need Python 3.10 or newer.

```bash
git clone https://github.com/AndrewM8520/puzzle-library.git
cd puzzle-library
python3 server.py        # http://localhost:8086
```

On Windows, use `python server.py`. The library is saved in `data/`. `PORT`, `HOST`
and `DATA_DIR` can be changed with environment variables.

To have boxes read from the photo, set `ANTHROPIC_API_KEY` to a key from the
[Claude Console](https://platform.claude.com). It should cost a cent or two a photo.
Without a key everything else still works, and the details are typed in.

To run the tests (Node 22 or newer for the second lot):

```bash
pip install -r requirements-dev.txt
pytest                         # the server, 117 tests
node --test tests/*.mjs        # the photo and shelf code, 29 tests
```

Setting it up on a NAS, updating it and adding it to a home screen are in
[docs/setup.md](docs/setup.md).

## Design decisions

**The phone does the photo work.** iPhones save photos as HEIC, which Python can't open
without extra packages, but Safari can. So the page opens the photo, crops and
straightens it and sends the server plain JPEGs. The server never needs an image library.

**A person always checks.** Reading a box from a sideways photo goes wrong sometimes, so
nothing is saved until she presses the button. Anything she's typed herself stays, whatever
the photo says. The crop can be fixed by dragging its corners.

**Reading the box is optional.** It's the only part that costs money or sends anything
outside the house: the photo goes to Claude when a puzzle is added, and the puzzle's name,
brand and size when she taps "Find it online". With no key, neither happens. Photos added
with "Add more photos" are never sent.

**No login, and only on the home network.** Mum has no password to remember, and Tailscale
covers her when she's out. The cost is that anyone on the Wi-Fi can change the library.
Having no login also means any website open on her phone could try to, so the server only
accepts changes in a form that browsers won't send across sites, and only answers to
addresses used at home. It also checks that a change came from its own page.

**Hard to lose anything.** It asks before removing a puzzle or leaving a half-filled form. A
removed puzzle waits under "Recently removed" for 30 days, with a button to put it back. If a
photo doesn't reach the server the puzzle isn't saved without it. The server also copies its
database once a day and keeps two weeks of them.

**Made for someone who doesn't like computers.** One main button, buttons that say what they
do, and the way back always on the screen. The writing follows the text size set on the phone.
If the library can't be reached it says the puzzles are safe, never that the cupboard is empty.

**No framework.** Python's own web server and SQLite cover it, so there are no packages to
keep updated and the container is the stock Python image. That's also why it calls Claude
with plain HTTPS requests and not Anthropic's package.

## Limitations and next steps

- HEIC photos and their dates, choosing several photos at once, and the phone's own text size
  haven't been tried on a real iPhone yet. The page has been tested in Chrome at iPhone and iPad sizes.
- It needs a connection. Searching with no signal would need HTTPS, so the phone can keep a copy.
- A results screenshot is kept as a picture. The time still has to be typed in.
- Box reading has only been tried on three photos with a real key. It got the brand, pieces,
  theme and crop right on all three, but could only read the name on one. When it can't, it
  describes the picture instead and says so, and the right name can be typed in.
- The missing pieces check is a helper, not a promise. On 89 real photos it found 11 of the
  23 gaps by itself and circled 5 things that weren't gaps. Claude looks for them too when
  there's a key, and the number can always be corrected.
- A dark puzzle on a dark table is hard to cut out, and usually needs its corners dragged.
- The page's own code (`app.js`) has no automated tests. The sums behind it do.
- There's no way to add lots of old photos at once. Mum's were done separately, before the
  library was copied to the NAS.

## How I built it

Claude (through Claude Code) wrote the code and the tests, and went through the old photos
to fill the library. I decided what it records, what to leave out and where it runs, and
picked the cupboard from a few drafts of how it could look.

## Licence

MIT. See [LICENSE](LICENSE).

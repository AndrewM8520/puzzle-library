import assert from "node:assert/strict";
import { test } from "node:test";
import * as s from "../static/shelves.js";

const puzzle = (title, fields = {}) => ({ title, brand: "", theme: "", pieces: null, finished: "", shape: "", notes: "",
  event: "", members: "", team: "", rating: null, competition: false, seconds: null, ...fields });
const titles = (puzzles) => puzzles.map((p) => p.title);
const names = (shelves) => shelves.map((shelf) => shelf.name);

const some = [
  puzzle("The lighthouse", { brand: "Ravensburger", pieces: 500, finished: "2025-04-21", theme: "Landscape", rating: 8 }),
  puzzle("Beach boxes", { brand: "Blue Opal", pieces: 1000, finished: "2026-05-16", theme: "Landscape" }),
  puzzle("Lorikeets", { brand: "Blue Opal", pieces: 500, finished: "2026-03-08", theme: "Birds", rating: 10 }),
  puzzle("Snowy village", { brand: "Ravensburger", pieces: 1000, finished: "2025-12-27" }),
  puzzle("Balloons", { brand: "Ravensburger", pieces: 1000, finished: "" }),
  puzzle("A Matter of Time"),
  puzzle("Mountain lake", { brand: "Holdson", pieces: 1500, finished: "2025-02-01", rating: 8 }),
];

test("by brand: fullest first, one-offs and unknowns together at the end", () => {
  const shelves = s.shelve(some, "brand");
  assert.deepEqual(names(shelves), ["Ravensburger", "Blue Opal", "Other brands"]);
  assert.deepEqual(titles(shelves[2].puzzles).sort(), ["A Matter of Time", "Mountain lake"]);
  assert.equal(shelves[0].note, "3 puzzles");
});

test("smallest on top of the pile", () => {
  assert.deepEqual(titles(s.shelve(some, "brand")[1].puzzles), ["Lorikeets", "Beach boxes"]);
});

test("by year, pieces, theme and rating", () => {
  assert.deepEqual(names(s.shelve(some, "year")), ["2026", "2025", "Date not known"]);
  assert.deepEqual(names(s.shelve(some, "pieces")), ["500 pieces", "1,000 pieces", "1,500 pieces", "Pieces not known"]);
  assert.deepEqual(names(s.shelve(some, "theme")), ["Birds", "Landscape", "No theme yet"]);
  assert.deepEqual(names(s.shelve(some, "rating")), ["10 out of 10", "8 out of 10", "Not rated yet"]);
});

test("A to Z ignores The and A, and keeps its order on the shelf", () => {
  const shelves = s.shelve(some, "title");
  assert.deepEqual(shelves.flatMap((shelf) => titles(shelf.puzzles)),
    ["Balloons", "Beach boxes", "The lighthouse", "Lorikeets", "A Matter of Time", "Mountain lake", "Snowy village"]);
  assert.deepEqual(names(shelves), ["B to S"]);
  const odd = s.shelve([puzzle("“Zoo”"), puzzle("Été"), puzzle("1000 cats")], "title");
  assert.deepEqual(titles(odd[0].puzzles), ["1000 cats", "Été", "“Zoo”"]);
  assert.equal(odd[0].name, "0 to Z");
});

test("a long shelf is split, and says where you are", () => {
  const many = Array.from({ length: 17 }, (_, i) => puzzle(`Puzzle ${i + 1}`, { brand: "Holdson" }));
  const shelves = s.shelve(many, "brand");
  assert.deepEqual(shelves.map((shelf) => shelf.note), ["1 to 8 of 17", "9 to 16 of 17", "17 of 17"]);
  assert.equal(shelves.flatMap((shelf) => shelf.puzzles).length, 17);
});

test("no puzzle goes missing however they're arranged", () => {
  for (const by of Object.keys(s.SORTS)) {
    assert.equal(s.shelve(some, by).flatMap((shelf) => shelf.puzzles).length, some.length, by);
    assert.deepEqual(s.shelve([], by), []);
  }
});

test("search looks everywhere, in any order, whatever the accents", () => {
  assert.deepEqual(titles(s.search(some, "opal 1000")), ["Beach boxes"]);
  assert.deepEqual(titles(s.search(some, "  LIGHTHOUSE ")), ["The lighthouse"]);
  assert.deepEqual(titles(s.search([puzzle("Café in Paris")], "cafe")), ["Café in Paris"]);
  for (const typed of ["merlin's", "merlin’s", "merlins"]) assert.equal(s.search([puzzle("Merlin's Laboratory")], typed).length, 1, typed);
  assert.equal(s.search(some, "").length, some.length);
  assert.deepEqual(s.search(some, "dinosaur"), []);
  assert.deepEqual(titles(s.search([...some, puzzle("Dragonfly", { unfinished: true })], "never finished")), ["Dragonfly"]);
});

test("a slip in the spelling still finds it", () => {
  const near = (typed) => titles(s.closest(some, typed));
  assert.deepEqual(near("lorikets"), ["Lorikeets"]);
  assert.deepEqual(near("ligthouse"), ["The lighthouse"]);
  assert.deepEqual(near("beech boxes"), ["Beach boxes"]);
  assert.deepEqual(near("the mountain lake at dawn"), ["Mountain lake"]);
  assert.deepEqual(near("ravensberger 500"), ["The lighthouse"]);
});

test("but it doesn't guess wildly", () => {
  const near = (typed) => titles(s.closest(some, typed));
  assert.deepEqual(near("dinosaur"), []);
  assert.deepEqual(near("ravensburger dinosaurs"), []); // or every Ravensburger would be "close"
  assert.deepEqual(near("cat"), []);
  assert.deepEqual(near("1001"), []);
  assert.deepEqual(near("the"), []);
  assert.deepEqual(near(""), []);
  assert.equal(s.closest(Array.from({ length: 20 }, () => puzzle("Lorikeets")), "lorikets").length, 6);
});

test("competition times are only compared like with like", () => {
  const race = (title, fields) => puzzle(title, { competition: true, pieces: 500, ...fields });
  const shelves = s.competitions([...some, race("Slow", { team: "solo", seconds: 5000 }), race("Fast", { team: "solo", seconds: 3000 }),
    race("No time", { team: "solo" }), race("Together", { team: "team", seconds: 2000 }), race("Big", { pieces: 1000, team: "solo", seconds: 9000 })]);
  assert.deepEqual(names(shelves), ["500 pieces, solo", "500 pieces, in a team", "1,000 pieces, solo"]);
  assert.deepEqual(titles(shelves[0].puzzles), ["Fast", "Slow", "No time"]);
});

test("teammates and favourites, the most frequent first", () => {
  const played = [puzzle("a", { members: "Sue, Jan" }), puzzle("b", { members: "Jan" }), puzzle("c", { members: " , " })];
  assert.deepEqual(s.teammates(played), ["Jan", "Sue"]);
  assert.deepEqual(s.favourites(some, "brand", 2), ["Ravensburger", "Blue Opal"]);
});

test("times and dates", () => {
  assert.equal(s.duration(7325), "2 hr 2 min 5 sec");
  assert.equal(s.duration(3600), "1 hr");
  assert.equal(s.clock(7325), "2:02:05");
  assert.equal(s.clock(2892), "48:12");
  assert.equal(s.day("2026-01-01"), "1 January 2026");
  assert.equal(s.count(1, "piece"), "1 piece");
  assert.equal(s.count(1000, "piece"), "1,000 pieces");
});

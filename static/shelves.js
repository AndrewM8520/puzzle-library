// Which puzzles go on which shelf, and how names, dates and times are written.
// Nothing here touches the page, so tests/shelves.test.mjs can run it on its own.

export const number = (n) => n.toLocaleString("en-AU");
export const count = (n, thing) => (n === 1 ? `1 ${thing}` : `${number(n)} ${thing}s`);

/** "2026-12-25" as "25 December 2026", without letting the time zone shift the day. */
export function day(iso, options = { day: "numeric", month: "long", year: "numeric" }) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-AU", options);
}

/** 7325 as "2 hr 2 min 5 sec". */
export function duration(seconds) {
  const parts = [[Math.floor(seconds / 3600), "hr"], [Math.floor(seconds / 60) % 60, "min"], [seconds % 60, "sec"]];
  return parts.filter(([n]) => n).map(([n, unit]) => `${n} ${unit}`).join(" ");
}

/** 7325 as "2:02:05", short enough for the side of a box. */
export function clock(seconds) {
  const two = (n) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

// Without apostrophes, because an iPhone types a curly one and plenty of people type none.
const plain = (text) => text.normalize("NFD").replace(/[\u0300-\u036f'’‘]/g, "").toLowerCase();

/** How a title is filed: "The lighthouse at dusk" goes under L. */
export const filed = (title) => plain(title).replace(/^(the|an?)\s+/, "").replace(/^[^\p{L}\p{N}]+/u, "");

const byTitle = (a, b) => filed(a.title).localeCompare(filed(b.title), "en-AU", { numeric: true });
const newest = (a, b) => b.finished.localeCompare(a.finished) || byTitle(a, b);

/** Every word typed has to be somewhere in the puzzle's details. */
export function search(puzzles, typed) {
  const words = plain(typed).split(/\s+/).filter(Boolean);
  return puzzles.filter((p) => {
    const about = plain([p.title, p.brand, p.theme, p.pieces, p.finished.slice(0, 4), p.unfinished && "never finished unfinished",
      p.shape, p.notes, p.event, p.members].filter(Boolean).join(" "));
    return words.every((word) => about.includes(word));
  });
}

/** How many slips of the finger turn one word into another: a letter wrong, missing, extra or swapped. */
function slips(a, b) {
  let [before, last] = [[], Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    [before, last] = [last, row];
  }
  return last[b.length];
}

const SMALL_WORDS = new Set(["a", "an", "and", "at", "by", "in", "of", "on", "puzzle", "the", "to", "with"]);
const wordsOf = (text) => plain(text).split(/[^\p{L}\p{N}]+/u).filter((word) => word && !SMALL_WORDS.has(word));

/** What she may have meant when nothing matches: spelled a little differently, or with one word that
 *  isn't there. In a shop, "no" has to mean no. */
export function closest(puzzles, typed, most = 6) {
  const words = wordsOf(typed);
  const like = (word, others) => others.some((other) => other.startsWith(word)
    // Numbers are exact, and a short word is too easily turned into another one
    || (word.length > 3 && !/\d/.test(word) && slips(word, other) <= (word.length > 6 ? 2 : 1)));
  const scored = puzzles.map((p) => {
    const title = wordsOf(p.title);
    const about = [...title, ...wordsOf(p.brand), String(p.pieces || "")];
    const inTitle = words.filter((word) => like(word, title)).length;
    return { p, inTitle, score: words.filter((word) => like(word, about)).length };
  });
  return scored
    // Leaving a word out is only fair if what's left is in the name. The brand alone could be any of dozens.
    .filter(({ score, inTitle }) => score && (score === words.length || (inTitle && score === words.length - 1)))
    .sort((a, b) => b.score - a.score || b.inTitle - a.inTitle || newest(a.p, b.p))
    .slice(0, most).map(({ p }) => p);
}

function group(puzzles, nameOf) {
  const groups = new Map();
  for (const p of puzzles) {
    const name = nameOf(p);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(p);
  }
  return [...groups].map(([name, items]) => ({ name, puzzles: items }));
}

const OTHER = "Other brands";
const last = (name) => (a, b) => (a.name === name) - (b.name === name);
const byName = (a, b) => a.name.localeCompare(b.name, "en-AU");

/** The ways to arrange the cupboard. Each takes puzzles and returns [{name, puzzles}] in order. */
export const SORTS = {
  brand(puzzles) {
    const made = {};
    for (const p of puzzles) made[p.brand] = (made[p.brand] || 0) + 1;
    // A shelf for every brand she's done once would be mostly empty shelves.
    return group(puzzles.toSorted(newest), (p) => (p.brand && made[p.brand] > 1 ? p.brand : OTHER))
      .sort((a, b) => last(OTHER)(a, b) || b.puzzles.length - a.puzzles.length || byName(a, b));
  },
  theme(puzzles) {
    return group(puzzles.toSorted(newest), (p) => p.theme || "No theme yet")
      .sort((a, b) => last("No theme yet")(a, b) || byName(a, b));
  },
  year(puzzles) {
    return group(puzzles.toSorted(newest), (p) => p.finished.slice(0, 4) || "Date not known");
  },
  pieces(puzzles) {
    return group(puzzles.toSorted((a, b) => (a.pieces || 1e6) - (b.pieces || 1e6) || newest(a, b)),
      (p) => (p.pieces ? count(p.pieces, "piece") : "Pieces not known"));
  },
  rating(puzzles) {
    return group(puzzles.toSorted((a, b) => (b.rating || 0) - (a.rating || 0) || newest(a, b)),
      (p) => (p.rating ? `${p.rating} out of 10` : "Not rated yet"));
  },
  title(puzzles) {
    // Neighbouring letters share a shelf until it has enough on it: "A to C".
    const letters = group(puzzles.toSorted(byTitle), (p) => {
      const first = filed(p.title).charAt(0).toUpperCase();
      return /\p{L}/u.test(first) ? first : "0";
    });
    const shelves = [];
    for (const { name, puzzles: some } of letters) {
      const shelf = shelves.at(-1);
      if (shelf && shelf.puzzles.length + some.length <= PER_SHELF) {
        shelf.puzzles.push(...some);
        shelf.to = name;
      } else shelves.push({ from: name, to: name, puzzles: [...some] });
    }
    return shelves.map(({ from, to, puzzles: some }) => ({ name: to === "0" ? "0 to 9" : from === to ? from : `${from} to ${to}`, puzzles: some }));
  },
};

export const PER_SHELF = 8;

/** Splits big groups over several shelves, and stacks each with the smallest puzzles on top. */
export function shelve(puzzles, by) {
  return SORTS[by](puzzles).flatMap(({ name, puzzles: all }) => {
    const shelves = [];
    for (let i = 0; i < all.length; i += PER_SHELF) {
      const some = all.slice(i, i + PER_SHELF);
      const note = all.length > PER_SHELF
        ? `${i + 1}${some.length > 1 ? ` to ${i + some.length}` : ""} of ${all.length}` : count(all.length, "puzzle");
      shelves.push({ name, note, puzzles: by === "title" ? some : some.toSorted((a, b) => (a.pieces || 0) - (b.pieces || 0)) });
    }
    return shelves;
  });
}

/** Competition puzzles by size, and solo apart from team, so times on a shelf can be compared. */
export function competitions(puzzles) {
  const entered = puzzles.filter((p) => p.competition)
    .toSorted((a, b) => (a.pieces || 1e6) - (b.pieces || 1e6) || a.team.localeCompare(b.team)
      || (a.seconds || 1e6) - (b.seconds || 1e6) || newest(a, b));
  return group(entered, (p) => [p.pieces ? count(p.pieces, "piece") : "Pieces not known",
    { solo: "solo", team: "in a team" }[p.team]].filter(Boolean).join(", "))
    .map(({ name, puzzles: all }) => ({ name, note: count(all.length, "puzzle"), puzzles: all }));
}

/** People she's been on a team with, the most frequent first. */
export function teammates(puzzles) {
  const times = {};
  for (const p of puzzles) {
    for (const name of p.members.split(",").map((n) => n.trim()).filter(Boolean)) times[name] = (times[name] || 0) + 1;
  }
  return Object.keys(times).sort((a, b) => times[b] - times[a] || a.localeCompare(b));
}

/** Brands or sizes to offer as buttons: the most used first. */
export function favourites(puzzles, key, most) {
  const times = new Map();
  for (const p of puzzles) if (p[key]) times.set(p[key], (times.get(p[key]) || 0) + 1);
  return [...times].sort((a, b) => b[1] - a[1]).slice(0, most).map(([value]) => value);
}

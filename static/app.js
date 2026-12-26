import * as photos from "./photo.js";
import { SORTS, clock, competitions, count, day, duration, favourites, number, search, shelve, teammates } from "./shelves.js";

const $ = (selector, within = document) => within.querySelector(selector);

const state = { puzzles: [], themes: [], reading: false, version: 0, view: "all", by: "brand", typed: "", checking: false };

// ------------------------------------------------------------------ small helpers

/** make("p.none", {title: "x"}, child, "text"): an element, never from a string of HTML */
function make(what, props = {}, ...children) {
  const [tag, ...classes] = what.split(".");
  const el = document.createElement(tag);
  el.className = classes.join(" ");
  Object.assign(el, props);
  el.append(...children.filter((c) => c !== null && c !== undefined));
  return el;
}

/** Settings are only a convenience, and private browsing can refuse to keep them. */
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* fine without */ } };
const remembered = (key) => { try { return localStorage.getItem(key); } catch { return null; } };

const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};

const image = (name) => (name ? `/images/${name}` : "");

// ------------------------------------------------------------------ the server

async function api(method, path, body) {
  const jpeg = body instanceof Blob;
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { "Content-Type": jpeg ? "image/jpeg" : "application/json" } : {},
      body: body && !jpeg ? JSON.stringify(body) : body,
    });
  } catch {
    $("#offline").hidden = false;
    throw new Error("Can't reach the puzzle library. Check the Wi-Fi and try again.");
  }
  $("#offline").hidden = true;
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error || `The server answered ${response.status}`);
  return answer;
}

async function load() {
  const { puzzles, themes, reading, version } = await api("GET", "/api/puzzles");
  Object.assign(state, { puzzles, themes, reading, version });
  draw();
}

const change = (puzzle, fields) => api("PATCH", `/api/puzzles/${puzzle.id}`, fields);

// ------------------------------------------------------------------ a message at the bottom

let toastTimer;
function toast(text, undo) {
  const el = $("#toast");
  const button = $("button", el);
  ($("dialog[open]") || document.body).append(el); // an open sheet covers everything outside it
  $("span", el).textContent = text;
  button.hidden = !undo;
  button.onclick = async () => {
    el.hidden = true;
    try { await undo(); await load(); } catch (e) { toast(e.message); }
  };
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

// ------------------------------------------------------------------ the cupboard

function box(puzzle, { showBrand, showTime }) {
  const { pieces } = puzzle;
  const size = pieces && pieces < 750 ? "small" : !pieces || pieces < 1250 ? "medium" : "large";
  const team = puzzle.team === "team" && puzzle.members ? `With ${puzzle.members}` : "";
  const under = showTime ? [puzzle.event, team].filter(Boolean).join(". ") : showBrand ? puzzle.brand : "";
  const side = showTime ? (puzzle.seconds ? clock(puzzle.seconds) : "") : pieces ? number(pieces) : "";
  const el = make(`button.box.${size}`, { type: "button" },
    puzzle.thumb ? make("img", { src: image(puzzle.thumb), alt: "", loading: "lazy" }) : make("i.blank"),
    make("span", {}, puzzle.title, under ? make("small", {}, under) : null, puzzle.unfinished ? make("small", {}, "Never finished") : null),
    side ? make("b", {}, side) : null);
  if (puzzle.color) el.style.setProperty("--c", puzzle.color);
  el.dataset.id = puzzle.id;
  return el;
}

function shelf({ name, note, puzzles }, options) {
  return make("section.shelf", {},
    make("div.pile", {}, ...puzzles.map((p) => box(p, options))),
    make("div.board"),
    make("h2.plate", {}, name, make("span", {}, note)));
}

function draw() {
  const { view, by, typed } = state;
  const toCheck = state.puzzles.filter((p) => p.to_check);
  if (!toCheck.length) state.checking = false;
  const contests = view === "competitions";
  const from = state.checking ? toCheck : contests ? state.puzzles.filter((p) => p.competition) : state.puzzles;
  const found = search(from, typed);
  const shelves = contests ? competitions(found) : shelve(found, by);
  const options = { showTime: contests, showBrand: by !== "brand" };

  const done = from.filter((p) => !p.unfinished);
  const total = done.reduce((sum, p) => sum + (p.pieces || 0), 0);
  $("#count").textContent = typed.trim() ? `${number(found.length)} found`
    : from.length ? `${count(done.length, "puzzle")} finished, ${count(total, "piece")}` : "";
  for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", b.dataset.view === view);
  for (const b of document.querySelectorAll("[data-by]")) b.setAttribute("aria-pressed", b.dataset.by === by);
  $("#sort").hidden = contests;
  $("#to-check").hidden = !toCheck.length || contests;
  $("#to-check").textContent = state.checking ? "Show all the puzzles again"
    : `${count(toCheck.length, "puzzle")} to check`;

  $("#shelves").replaceChildren(...(shelves.length
    ? shelves.map((s) => shelf(s, { ...options, showBrand: options.showBrand || s.name === "Other brands" }))
    : [nothing(typed.trim(), contests)]));
}

function nothing(typed, contests) {
  if (typed) return make("p.none", {}, contests ? "No competition puzzle like that." : "No puzzle like that yet, so it's a new one.");
  if (contests) return make("p.none", {}, "No competition puzzles yet. When you add one, tick “This was a competition puzzle”.");
  const add = make("button.btn", { type: "button", onclick: () => edit() }, "Add the first puzzle");
  return make("div.none", {}, make("p", {}, "The cupboard is empty."), add);
}

$(".views").addEventListener("click", (e) => {
  const view = e.target.closest("[data-view]")?.dataset.view;
  if (!view) return;
  Object.assign(state, { view, checking: false });
  draw();
});
$("#sort").addEventListener("click", (e) => {
  const by = e.target.closest("[data-by]")?.dataset.by;
  if (!by) return;
  state.by = by;
  remember("by", by);
  draw();
});
$("#find").addEventListener("input", (e) => { state.typed = e.target.value; draw(); });
$("#to-check").addEventListener("click", () => { state.checking = !state.checking; draw(); });
$("#shelves").addEventListener("click", (e) => {
  const id = e.target.closest("[data-id]")?.dataset.id;
  if (id) open(id);
});
$("#add").addEventListener("click", () => edit());

// ------------------------------------------------------------------ one puzzle

const sheet = $("#puzzle");
let opened = null;

const SHAPES = [["standard", "Standard"], ["panoramic", "Panoramic"], ["round", "Round"], ["3d", "3D"]];

const find = (id) => state.puzzles.find((p) => p.id === id);

function drawRings(el, gaps) {
  el.replaceChildren(...gaps.map(([x, y]) => {
    const ring = make("i");
    ring.style.left = `${x * 100}%`;
    ring.style.top = `${y * 100}%`;
    return ring;
  }));
}

function open(id) {
  const p = find(id);
  if (!p) return;
  opened = id;
  $("#p-lid").style.setProperty("--c", p.color || "");
  $("#p-title").textContent = p.title;
  $("#p-pieces").replaceChildren(...(p.pieces ? [number(p.pieces), make("small", {}, "pieces")] : []));
  $(".picture", sheet).hidden = !(p.picture || p.photo);
  Object.assign($("#p-picture"), { src: image(p.picture || p.photo),
    alt: p.box_only ? `The box of ${p.title}` : p.unfinished ? `${p.title}, as far as it got` : `${p.title}, finished` });
  $("#p-question").hidden = !p.to_check;
  $("#p-question p").textContent = p.to_check;
  drawRings($("#p-rings"), p.gaps);
  $("#p-rings").hidden = true;

  const team = p.team === "solo" ? "Solo" : p.team === "team" ? (p.members ? `Team: ${p.members}` : "In a team") : "";
  const facts = [
    ["Brand", p.brand],
    ["Theme", p.theme],
    ["Finished", p.unfinished ? `Never${p.finished ? `. Put away ${day(p.finished)}` : ""}` : p.finished && day(p.finished)],
    ["Rating", p.rating && `${p.rating} out of 10`],
    ["Missing", p.missing === 0 ? "None" : p.missing && count(p.missing, "piece")],
    ["Shape", p.shape && Object.fromEntries(SHAPES)[p.shape]],
    ["Competition", p.competition && [p.event, team, p.seconds && duration(p.seconds)].filter(Boolean).join("\n")],
    ["Online", p.link && make("a", { href: p.link, target: "_blank", rel: "noopener noreferrer" },
      new URL(p.link).hostname.replace(/^www\./, ""))],
    ["Notes", p.notes],
  ];
  if (p.competition && !facts[6][1]) facts[6][1] = "Yes";
  $("#p-facts").replaceChildren(...facts.filter(([, value]) => value)
    .flatMap(([name, value]) => [make("dt", {}, name), make("dd", {}, value)]));

  const act = (name) => $(`.acts > [data-do=${name}]`, sheet);
  act("gaps").hidden = !p.gaps.length;
  act("gaps").textContent = "Show the gaps";
  act("photo").hidden = !(p.photo && p.picture);
  act("photo").textContent = "Show the whole photo";
  act("find-link").hidden = Boolean(p.link) || !state.reading;
  act("find-link").disabled = false;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}

const puzzleActions = {
  close() { sheet.close(); },
  edit(p) { edit(p); },
  async fine(p) {
    await change(p, { to_check: "" });
    await load();
    const next = state.checking && state.puzzles.find((other) => other.to_check);
    if (next) open(next.id); else sheet.close();
    toast("Checked");
  },
  gaps(p, button) {
    $("#p-rings").hidden = !$("#p-rings").hidden;
    button.textContent = $("#p-rings").hidden ? "Show the gaps" : "Hide the gaps";
    if (!$("#p-rings").hidden) sheet.scrollTop = 0;
  },
  photo(p, button) {
    const whole = button.textContent === "Show the whole photo";
    $("#p-picture").src = image(whole ? p.photo : p.picture);
    $("#p-rings").hidden = true;
    button.textContent = whole ? "Show just the puzzle" : "Show the whole photo";
    sheet.scrollTop = 0;
  },
  async "find-link"(p, button) {
    button.disabled = true;
    button.textContent = "Looking online";
    try {
      const { link } = await api("POST", "/api/link", { title: p.title, brand: p.brand, pieces: p.pieces });
      if (link) await change(p, { link });
      await load();
      if (opened === p.id && sheet.open) open(p.id);
      toast(link ? "Found it online" : "Couldn't find a page for this one");
    } finally {
      button.disabled = false;
      button.textContent = "Find it online";
    }
  },
  async remove(p) {
    await api("DELETE", `/api/puzzles/${p.id}`);
    sheet.close();
    await load();
    toast(`Removed ${p.title}`, () => change(p, { deleted: false }));
  },
};

sheet.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-do]");
  if (!button) return;
  try { await puzzleActions[button.dataset.do](find(opened), button); } catch (error) { toast(error.message); }
});

// ------------------------------------------------------------------ rows of buttons to choose from

/** Fills an element with buttons, one of which can be chosen. Tapping the chosen one clears it.
 *  `other` adds a last button that opens a box to type in: {label, placeholder, number}. */
function choices(el, options, { other, change: changed = () => {} } = {}) {
  let value = null;
  let input = null;
  const buttons = options.map(([v, text]) => make("button", { type: "button", onclick: () => pick(value === v ? null : v, true) }, text));
  if (other) {
    input = make("input", { type: "text", placeholder: other.placeholder, ariaLabel: other.placeholder, hidden: true,
      autocomplete: "off", maxLength: 60, inputMode: other.number ? "numeric" : "text" });
    const read = () => (other.number ? parseInt(input.value.replace(/\D/g, ""), 10) || null : input.value.trim() || null);
    input.oninput = () => { value = read(); };
    input.onchange = () => changed(value);
    buttons.push(make("button", { type: "button", onclick: () => {
      const opening = input.hidden;
      pick(null, true);
      input.hidden = !opening;
      buttons.at(-1).setAttribute("aria-pressed", opening);
      if (opening) input.focus();
    } }, other.label));
  }
  function pick(v, byHand) {
    value = v;
    const at = options.findIndex(([option]) => option === v);
    const typed = other && v !== null && v !== "" && at < 0;
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", i === at || Boolean(typed && i === buttons.length - 1)));
    if (input) {
      input.hidden = !typed;
      input.value = typed ? String(v) : "";
    }
    if (byHand) changed(value);
  }
  el.replaceChildren(...buttons, ...(input ? [input] : []));
  pick(null);
  return { get value() { return value; }, set value(v) { pick(v); } };
}

// ------------------------------------------------------------------ adding and editing

const editor = $("#editor");
const form = $("#form");
const field = Object.fromEntries(["file", "title", "finished", "unfinished", "competition", "hours", "minutes", "seconds", "members",
  "event", "link", "notes"].map((name) => [name, $(`#f-${name}`)]));
let pick = {};
let draft = null; // what's being added or edited: see edit()

function edit(puzzle) {
  const known = favourites(state.puzzles, "brand", 8);
  const sizes = [...new Set([500, 1000, 1500, 2000, ...favourites(state.puzzles, "pieces", 3)])].sort((a, b) => a - b);
  const touched = (name) => () => draft.touched.add(name);
  pick = {
    pieces: choices($("#f-pieces"), sizes.map((n) => [n, number(n)]), {
      other: { label: "Another", placeholder: "How many?", number: true },
      change: () => { draft.touched.add("pieces"); countGaps(); },
    }),
    brand: choices($("#f-brand"), known.map((b) => [b, b]), {
      other: { label: "Another", placeholder: "Brand name" }, change: touched("brand") }),
    theme: choices($("#f-theme"), state.themes.map((t) => [t, t]), {
      other: { label: "Another", placeholder: "Theme" }, change: touched("theme") }),
    rating: choices($("#f-rating"), Array.from({ length: 10 }, (_, i) => [i + 1, String(i + 1)])),
    missing: choices($("#f-missing"), [0, 1, 2, 3, 4, 5].map((n) => [n, n ? String(n) : "None"]), {
      other: { label: "More", placeholder: "How many?", number: true }, change: touched("missing") }),
    team: choices($("#f-team"), [["solo", "Solo"], ["team", "Team"]], { change: showTeam }),
    shape: choices($("#f-shape"), SHAPES, { change: touched("shape") }),
  };

  form.reset();
  const p = puzzle || { title: "", finished: today(), members: "", event: "", link: "", notes: "", gaps: [], corners: [] };
  // `images` is what will be saved with the puzzle, `touched` the details she's filled in herself,
  // `work` whatever is still going on with the photo, `source` the photo as a canvas once opened, and
  // `seen` the gaps Claude saw in it.
  draft = { puzzle, images: {}, touched: new Set(puzzle ? Object.keys(pick) : []), work: null, source: null,
    corners: p.corners, gaps: p.gaps, seen: [], boxOnly: Boolean(p.box_only), board: null, flat: null };
  for (const name of ["title", "finished", "members", "event", "link", "notes"]) field[name].value = p[name] || "";
  for (const name of Object.keys(pick)) pick[name].value = p[name] || (name === "missing" ? p.missing ?? null : null);
  field.unfinished.checked = Boolean(p.unfinished);
  field.competition.checked = Boolean(p.competition) || (!puzzle && state.view === "competitions");
  if (p.seconds) {
    [field.hours.value, field.minutes.value, field.seconds.value] = [p.seconds / 3600, p.seconds / 60 % 60, p.seconds % 60].map(Math.floor);
  }
  $("#e-title").textContent = puzzle ? "Edit puzzle" : "Add a puzzle";
  $("#save").textContent = puzzle ? "Save changes" : "Add to the library";
  $("#e-error").hidden = true;
  $("#e-photo").classList.remove("busy"); // left on if the last one was cancelled part way
  say("");
  showUnfinished();
  showCompetition();
  showTeam();
  showPhoto(image(p.picture || p.photo), p.picture ? p.gaps : []);
  editor.showModal();
  editor.scrollTop = 0;
}

const say = (text) => { $("#e-status").textContent = text; };

function showPhoto(url, gaps = []) {
  const img = $("#e-photo img");
  img.hidden = !url;
  if (url) img.src = url; else img.removeAttribute("src");
  $("#e-photo").classList.toggle("has", Boolean(url));
  $("#e-photo-acts").hidden = !url;
  drawRings($("#e-rings"), gaps);
  $("#e-rings").hidden = !gaps.length;
}

// The rings are placed by percentages, so their layer has to be exactly as big as the picture.
new ResizeObserver(([entry]) => {
  Object.assign($("#e-rings").style, { width: `${entry.contentRect.width}px`, height: `${entry.contentRect.height}px` });
}).observe($("#e-photo img"));

function showUnfinished() {
  const { checked } = field.unfinished;
  $("#e-when").textContent = checked ? "Put away on" : "Finished on";
  $("#e-missing").hidden = checked; // most of them are
  $("#e-rings").hidden = checked || !draft.gaps.length;
}

function showCompetition() { $("#e-competition").hidden = !field.competition.checked; }

function showTeam() {
  $("#e-members").hidden = pick.team.value !== "team";
  const names = teammates(state.puzzles).slice(0, 8);
  $("#e-teammates").replaceChildren(...names.map((name) => make("button", { type: "button", onclick: () => {
    const now = field.members.value.split(",").map((n) => n.trim()).filter(Boolean);
    if (!now.includes(name)) field.members.value = [...now, name].join(", ");
  } }, name)));
}

field.unfinished.addEventListener("change", showUnfinished);
field.competition.addEventListener("change", showCompetition);
for (const name of ["title", "finished", "unfinished"]) field[name].addEventListener("input", () => draft.touched.add(name));

// ------------------------------------------------------------------ the photo

const canvas = (width, height) => Object.assign(document.createElement("canvas"), { width, height });

/** A smaller copy, as a canvas. */
function shrunk(from, [width, height]) {
  const small = canvas(width, height);
  const context = small.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingQuality = "high";
  context.drawImage(from, 0, 0, width, height);
  return small;
}

const pixels = (from) => from.getContext("2d").getImageData(0, 0, from.width, from.height);

const jpeg = (from, quality = 0.86) => new Promise((resolve, reject) => {
  from.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The phone ran out of memory. Close some apps and try again."))),
    "image/jpeg", quality);
});

const keep = async (from) => (await api("POST", "/api/photos", await jpeg(from))).name;

async function openImage(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return shrunk(img, photos.within(img.naturalWidth, img.naturalHeight, 3200));
}

/** Runs one step of work on the photo, unless the form has moved on to something else since. */
function working(job) {
  const mine = draft;
  const work = (async () => {
    $("#e-photo").classList.add("busy");
    try {
      await job(mine, () => { if (mine !== draft || mine.work !== work) throw new Error("stale"); });
    } catch (e) {
      if (mine === draft && mine.work === work) say(e.message);
    } finally {
      if (mine === draft && mine.work === work) {
        $("#e-photo").classList.remove("busy");
        mine.work = null;
      }
    }
  })();
  mine.work = work;
  return work;
}

field.file.addEventListener("change", () => {
  const [file] = field.file.files;
  field.file.value = "";
  if (file) addPhoto(file);
});

function addPhoto(file) {
  const url = URL.createObjectURL(file);
  return working(async (mine, check) => {
    await null; // so mine.work is set before anything below looks at it
    showPhoto(url);
    say("Getting the photo ready");
    let source;
    try {
      source = await openImage(url);
    } catch {
      showPhoto("");
      // Safari opens HEIC, the iPhone's own kind of photo. Browsers on a computer mostly don't.
      throw new Error("This browser can't open that photo. If it's a HEIC file, add it from the iPhone instead.");
    }
    const taken = photos.takenAt(await file.arrayBuffer());
    check();
    Object.assign(mine, { source, corners: [], gaps: [], seen: [], boxOnly: false, board: null, flat: null });
    if (taken && !mine.touched.has("finished")) field.finished.value = taken.slice(0, 10);
    const undated = !taken && !mine.touched.has("finished") ? " The photo didn't say when it was taken, so check the date." : "";

    const { name, used_by: usedBy } = await api("POST", "/api/photos", await jpeg(source));
    check();
    mine.images = { photo: name, picture: "", thumb: await keep(shrunk(source, thumbSize(source))) };
    check();
    if (usedBy && usedBy !== mine.puzzle?.id) throw new Error(`This photo is already in the library, as ${find(usedBy)?.title || "another puzzle"}.`);
    if (!state.reading) return say(`Type in what's on the box. To straighten the picture, choose Fix the crop.${undated}`);

    say("Reading the box");
    const forClaude = shrunk(source, photos.sizeForClaude(source.width, source.height));
    let found;
    try {
      found = await api("POST", "/api/read", await jpeg(forClaude, 0.9));
    } catch (e) {
      check();
      return say(`${e.message}.${undated}`);
    }
    check();
    fill(mine, found);
    const unnamed = found.title && !found.title_printed && !mine.touched.has("title")
      ? " It couldn't read a name on the box, so this one only describes the picture." : "";
    mine.boxOnly = found.shows === "box";
    mine.seen = photos.scaleQuad(found.gaps, source.width / forClaude.width);
    const quad = photos.scaleQuad(found.corners, source.width / forClaude.width);
    if (!photos.isQuad(quad, source.width, source.height)) {
      return say(`Filled in from the box.${unnamed} Choose Fix the crop to straighten the picture.${undated}`);
    }
    say("Straightening the picture");
    if (mine.boxOnly) await makePicture(mine, quad, check); // a lid hasn't got a table round its picture
    else {
      const small = shrunk(source, photos.within(source.width, source.height, 1200));
      const scale = source.width / small.width;
      const better = photos.snapCorners(pixels(small), photos.scaleQuad(quad, 1 / scale));
      mine.board = better.board;
      await makePicture(mine, photos.scaleQuad(better.quad, scale), check);
    }
    const gaps = field.unfinished.checked ? " It's marked as never finished."
      : mine.gaps.length ? ` It looks like ${mine.gaps.length === 1 ? "a piece is" : `${mine.gaps.length} pieces are`} missing, circled on the picture.` : "";
    say(`Filled in from the photo. Fix anything that looks wrong.${unnamed}${gaps}${undated}`);
  }).finally(() => setTimeout(() => URL.revokeObjectURL(url), 1000));
}

/** Puts in what was read, except where she's already put something herself. */
function fill(mine, found) {
  if (found.title && !mine.touched.has("title")) field.title.value = found.title;
  for (const name of ["brand", "pieces", "theme"]) {
    if (found[name] && !mine.touched.has(name)) pick[name].value = found[name];
  }
  if (!mine.touched.has("unfinished")) field.unfinished.checked = found.shows === "unfinished";
  showUnfinished();
}

const thumbSize = ({ width, height }) => {
  const scale = Math.min(1, 200 / Math.min(width, height));
  return [Math.round(width * scale), Math.round(height * scale)];
};

/** Cuts the puzzle out of the photo, straightens it, and works out everything that follows from that. */
async function makePicture(mine, quad, check) {
  const { source } = mine;
  const aspect = photos.aspectOf(quad, source.width, source.height);
  const edge = Math.min(2200, Math.round(Math.max(...quad.map((p, i) => Math.hypot(p[0] - quad[(i + 1) % 4][0], p[1] - quad[(i + 1) % 4][1])))));
  const width = Math.round(aspect > 1 ? edge : edge * aspect);
  const height = Math.round(aspect > 1 ? edge / aspect : edge);
  const flat = canvas(width, height);
  const cut = photos.straighten(pixels(source), photos.inset(quad, 0.003), width, height);
  flat.getContext("2d", { willReadFrequently: true }).putImageData(new ImageData(cut.data, width, height), 0, 0);
  const thumb = shrunk(flat, thumbSize(flat));
  const picture = await keep(flat);
  check();
  Object.assign(mine.images, { picture, thumb: await keep(thumb), color: photos.boxColour(pixels(thumb)) });
  check();
  Object.assign(mine, { corners: quad, flat });
  if (!mine.touched.has("shape")) pick.shape.value = Math.max(aspect, 1 / aspect) >= 1.8 ? "panoramic" : "standard";
  mine.gaps = [];
  countGaps();
  showPhoto(image(picture), mine.gaps);
}

/** Needs the number of pieces to know how big a gap would be, so it runs again if that changes. */
function countGaps() {
  const { flat, board, corners, seen, boxOnly } = draft;
  const pieces = pick.pieces.value || 1000;
  if (!flat || boxOnly || field.unfinished.checked || pieces < 24) return;
  const known = seen.map((p) => photos.placeIn(corners, p)).filter((p) => p.every((n) => n > 0 && n < 1));
  const gaps = photos.findGaps(pixels(shrunk(flat, photos.gapSize(flat.width, flat.height, pieces))), board, known);
  // Dozens of them means the picture itself is the colour of the table, so there's no telling.
  const sure = gaps.length <= 12;
  draft.gaps = sure ? gaps : [];
  if (!draft.touched.has("missing")) pick.missing.value = sure ? gaps.length : null;
  drawRings($("#e-rings"), draft.gaps);
  $("#e-rings").hidden = !draft.gaps.length;
}

// ------------------------------------------------------------------ straightening by hand

const cropper = $("#cropper");
const dots = [...cropper.querySelectorAll(".dot")];
let crop = null; // {quad, width, height}, in the photo's own pixels

async function openCropper() {
  const mine = draft;
  if (!mine.source) mine.source = await openImage(image(mine.images.photo || mine.puzzle.photo));
  if (mine !== draft) return;
  const { width, height } = mine.source;
  const quad = mine.corners.length === 4 ? mine.corners
    : [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]].map(([x, y]) => [x * width, y * height]);
  crop = { quad: quad.map((p) => [...p]), width, height };
  $("#c-photo").src = image(mine.images.photo || mine.puzzle.photo);
  await $("#c-photo").decode();
  cropper.showModal();
  cropper.scrollTop = 0;
  drawCrop();
}

function drawCrop() {
  const { quad, width, height } = crop;
  dots.forEach((dot, i) => {
    dot.style.left = `${quad[i][0] / width * 100}%`;
    dot.style.top = `${quad[i][1] / height * 100}%`;
  });
  $("svg", cropper).setAttribute("viewBox", `0 0 ${width} ${height}`);
  $("svg", cropper).setAttribute("preserveAspectRatio", "none");
  $("#c-line").setAttribute("points", quad.map((p) => p.join(",")).join(" "));
  $("#c-line").style.strokeWidth = String(2.5 * width / Math.max(1, $("#c-photo").clientWidth));
}

/** A round close-up, because the finger doing the dragging is on top of the corner. */
function drawLoupe([x, y], fingerX) {
  const loupe = $("#c-loupe");
  const context = loupe.getContext("2d");
  const across = crop.width / $("#c-photo").clientWidth * 50; // photo pixels shown, half of them each way
  context.fillStyle = "#2f1f40";
  context.fillRect(0, 0, 240, 240);
  context.drawImage(draft.source, x - across / 2, y - across / 2, across, across, 0, 0, 240, 240);
  context.fillStyle = "#fff";
  context.fillRect(119, 90, 2, 60);
  context.fillRect(90, 119, 60, 2);
  loupe.style.left = fingerX > 0.5 ? "8px" : "auto";
  loupe.style.right = fingerX > 0.5 ? "auto" : "8px";
  loupe.hidden = false;
}

function moveDot(i, x, y) {
  crop.quad[i] = [Math.min(crop.width, Math.max(0, x)), Math.min(crop.height, Math.max(0, y))];
  drawCrop();
}

dots.forEach((dot, i) => {
  let grip = null; // how far from the corner itself the finger took hold
  const at = (e) => {
    const area = $("#c-photo").getBoundingClientRect();
    return [(e.clientX - area.left) / area.width * crop.width, (e.clientY - area.top) / area.height * crop.height];
  };
  dot.addEventListener("pointerdown", (e) => {
    const [x, y] = at(e);
    grip = [crop.quad[i][0] - x, crop.quad[i][1] - y];
    dot.setPointerCapture(e.pointerId);
    drawLoupe(crop.quad[i], x / crop.width);
  });
  dot.addEventListener("pointermove", (e) => {
    if (!grip) return;
    const [x, y] = at(e);
    moveDot(i, x + grip[0], y + grip[1]);
    drawLoupe(crop.quad[i], x / crop.width);
  });
  for (const over of ["pointerup", "pointercancel"]) {
    dot.addEventListener(over, () => { grip = null; $("#c-loupe").hidden = true; });
  }
  dot.addEventListener("keydown", (e) => {
    const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key] || [0, 0];
    if (!dx && !dy) return;
    e.preventDefault();
    const step = crop.width / (e.shiftKey ? 50 : 400);
    moveDot(i, crop.quad[i][0] + dx * step, crop.quad[i][1] + dy * step);
  });
});

cropper.addEventListener("click", (e) => {
  const action = e.target.closest("[data-do]")?.dataset.do;
  if (action === "close") cropper.close();
  if (action === "turn") {
    crop.quad = photos.turnQuad(crop.quad);
    drawCrop();
  }
  if (action === "done") {
    const { quad, width, height } = crop;
    if (!photos.isQuad(quad, width, height)) return toast("Those corners cross over. Go round the puzzle from the top left.");
    cropper.close();
    working(async (mine, check) => {
      await null;
      say("Straightening the picture");
      const [w, h] = photos.within(width, height, 1200);
      // Only for the table's colour: corners placed by hand stay where they were put.
      if (!mine.boxOnly) mine.board = photos.snapCorners(pixels(shrunk(mine.source, [w, h])), photos.scaleQuad(quad, w / width)).board;
      if (!mine.images.photo) mine.images.photo = mine.puzzle.photo;
      await makePicture(mine, quad, check);
      say("");
    });
  }
});

// ------------------------------------------------------------------ saving

editor.addEventListener("click", async (e) => {
  const action = e.target.closest("[data-do]")?.dataset.do;
  if (action === "close") editor.close();
  if (action === "another") field.file.click();
  if (action === "crop") {
    try { await draft.work; await openCropper(); } catch { say("Couldn't open that photo again."); }
  }
});
// The event comes a moment late, and by then she may have opened it again.
editor.addEventListener("close", () => { if (!editor.open) draft = { touched: new Set() }; });

function timeTaken() {
  const [h, m, s] = [field.hours, field.minutes, field.seconds].map((el) => Math.max(0, Math.floor(Number(el.value) || 0)));
  return h * 3600 + m * 60 + s || null;
}

/** Tidies a pasted address, or says what's wrong with it. */
function webPage(typed) {
  const text = typed.trim();
  if (!text) return "";
  const address = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(address);
    if (url.hostname.includes(".")) return url.href;
  } catch { /* fall through */ }
  throw Object.assign(new Error("That web page address doesn't look right."), { field: field.link });
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const mine = draft;
  const error = $("#e-error");
  error.hidden = true;
  $("#save").disabled = true;
  try {
    await mine.work; // the photo might still be on its way
    if (mine !== draft) return;
    const title = field.title.value.trim();
    if (!title) throw Object.assign(new Error("Give it a name so you can find it later."), { field: field.title });
    const unfinished = field.unfinished.checked;
    const inCompetition = field.competition.checked;
    const team = inCompetition ? pick.team.value || "" : "";
    const fields = {
      title,
      finished: field.finished.value,
      unfinished,
      notes: field.notes.value,
      link: webPage(field.link.value),
      competition: inCompetition,
      event: inCompetition ? field.event.value : "",
      seconds: inCompetition ? timeTaken() : null,
      members: team === "team" ? field.members.value : "",
      to_check: "",
      corners: mine.corners,
      gaps: unfinished ? [] : mine.gaps,
      box_only: mine.boxOnly,
      ...mine.images,
      ...Object.fromEntries(Object.entries(pick).map(([name, { value }]) => [name, value])),
      ...(unfinished ? { missing: null } : {}),
      team,
    };
    const saved = mine.puzzle ? await change(mine.puzzle, fields) : await api("POST", "/api/puzzles", fields);
    editor.close();
    if (!mine.puzzle) {
      state.typed = $("#find").value = "";
      findLinkLater(saved);
    }
    await load();
    if (mine.puzzle && sheet.open) open(saved.id);
    toast(mine.puzzle ? "Saved" : `Added ${saved.title}`);
  } catch (problem) {
    error.textContent = problem.message;
    error.hidden = false;
    (problem.field || error).scrollIntoView({ block: "center" });
    problem.field?.focus();
  } finally {
    $("#save").disabled = false;
  }
});

/** A new puzzle gets its link looked up without making her wait. If there isn't one, nothing's lost. */
async function findLinkLater(puzzle) {
  if (puzzle.link || !state.reading) return;
  try {
    const { link } = await api("POST", "/api/link", { title: puzzle.title, brand: puzzle.brand, pieces: puzzle.pieces });
    if (link) await change(puzzle, { link });
  } catch { /* there's a button for it on the puzzle */ }
}

// ------------------------------------------------------------------ keeping up with other phones

async function catchUp() {
  if (document.hidden) return;
  try {
    const { version } = await api("GET", "/api/version");
    if (version !== state.version) await load();
  } catch { /* the banner says so */ }
}
setInterval(catchUp, 15000);
document.addEventListener("visibilitychange", catchUp);

if (SORTS[remembered("by")]) state.by = remembered("by");
load().catch(() => draw());

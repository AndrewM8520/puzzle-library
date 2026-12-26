import assert from "node:assert/strict";
import { test } from "node:test";
import * as photos from "../static/photo.js";

// ------------------------------------------------------------------ made-up photos

const random = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const TABLE = [208, 172, 130];

/** A photo of a table with a puzzle on it: patches of colour inside the quad, wood grain outside. */
function scene(width, height, quad, { box = null, rim = 0, table = TABLE } = {}) {
  const next = random(5);
  const patches = Array.from({ length: 40 * 30 }, () => [next() * 230, next() * 200, next() * 230]);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [u, v] = photos.placeIn(quad, [x, y]);
      let colour = table.map((c) => c + (next() - 0.5) * 14);
      if (u >= 0 && u < 1 && v >= 0 && v < 1) colour = patches[Math.floor(v * 30) * 40 + Math.floor(u * 40)];
      // A striped tray rim hard up against the left of the picture
      else if (rim && u < 0 && u > -rim) colour = Math.floor(u / rim * 6) % 2 ? [90, 70, 60] : [215, 190, 150];
      if (box && x >= box[0] && x < box[2] && y >= box[1] && y < box[3]) colour = [30, 60, 170];
      data.set([...colour, 255], (y * width + x) * 4);
    }
  }
  return { data, width, height };
}

const away = (quad, other) => Math.max(...quad.map((p, i) => Math.hypot(p[0] - other[i][0], p[1] - other[i][1])));

// ------------------------------------------------------------------ dates

/** A photo's Exif block, in either byte order. */
function exif(when, little, tag = 0x9003) {
  const tiff = new DataView(new ArrayBuffer(80));
  const put = (at, size, value) => tiff[`setUint${size}`](at, value, little);
  tiff.setUint16(0, little ? 0x4949 : 0x4d4d);
  put(2, 16, 42);
  put(4, 32, 8);
  put(8, 16, 1);
  put(10, 16, 0x8769); put(12, 16, 4); put(14, 32, 1); put(18, 32, 26);
  put(26, 16, 1);
  put(28, 16, tag); put(30, 16, 2); put(32, 32, 20); put(36, 32, 44);
  [...when].forEach((c, i) => tiff.setUint8(44 + i, c.charCodeAt(0)));
  return [...new TextEncoder().encode("Exif\0\0"), ...new Uint8Array(tiff.buffer)];
}
const file = (...bytes) => new Uint8Array(bytes.flat()).buffer;
const text = (s) => [...new TextEncoder().encode(s)];

test("reads the date a photo was taken", () => {
  for (const little of [true, false]) {
    assert.equal(photos.takenAt(file([0xff, 0xd8, 0xff, 0xe1, 0, 90], exif("2026:12:13 14:02:11", little))), "2026-12-13T14:02:11");
  }
});

test("reads it from a HEIC, which mentions Exif once before the real thing", () => {
  const heic = file(text("\0\0\0\x18ftypheic"), text("infe\x02\0\0\0\0\x31\0\0Exif\0\0\0\0\x15infe"), [0, 0, 0, 6], exif("2024:02:29 09:00:00", false));
  assert.equal(photos.takenAt(heic), "2024-02-29T09:00:00");
});

test("says nothing rather than guess a date", () => {
  assert.equal(photos.takenAt(file(text("no date in here"))), "");
  assert.equal(photos.takenAt(file([])), "");
  assert.equal(photos.takenAt(file(exif("0000:00:00 00:00:00", true))), "");
  assert.equal(photos.takenAt(file(exif("2026:02:30 10:00:00", true))), "");
  assert.equal(photos.takenAt(file(exif("2026:12:13 14:02:11", true, 0x0132))), "", "a file date isn't when it was taken");
  assert.equal(photos.takenAt(file(exif("2026:12:13 14:02:11", true).slice(0, 40))), "", "cut short");
});

// ------------------------------------------------------------------ sizes

test("photos for Claude fit its limits, and use nearly all of them", () => {
  const cost = (w, h) => Math.ceil(w / 28) * Math.ceil(h / 28);
  for (const [w, h] of [[2400, 3200], [3200, 2400], [3200, 3200], [3200, 900]]) {
    const [sw, sh] = photos.sizeForClaude(w, h);
    assert.ok(cost(sw, sh) <= 4784 && Math.max(sw, sh) <= 2576, `${sw} by ${sh}`);
    assert.ok(cost(sw, sh) > 4500 || Math.max(sw, sh) > 2500, `${sw} by ${sh} is smaller than it needs to be`);
    assert.ok(Math.abs(sw / sh - w / h) < 0.005);
  }
  assert.deepEqual(photos.sizeForClaude(800, 600), [800, 600]);
});

test("a photo kept whole stays readable, and within what a phone can open", () => {
  assert.deepEqual(photos.sizeToKeep(1290, 2796), [1290, 2796]); // a screenshot, as it is
  assert.deepEqual(photos.sizeToKeep(1290, 9000), [1290, 9000]); // a long one, still as wide
  assert.deepEqual(photos.sizeToKeep(4032, 3024), [2666, 2000]);
  const [width, height] = photos.sizeToKeep(1290, 20000);
  assert.ok(width * height <= 12e6 && width > 800, `${width} by ${height}`);
});

test("only takes corners that go round a real shape", () => {
  const good = [[10, 10], [90, 12], [88, 70], [12, 68]];
  assert.ok(photos.isQuad(good, 100, 100));
  assert.ok(photos.isQuad(photos.turnQuad(good), 100, 100));
  for (const bad of [null, good.slice(1), [good[1], good[0], good[2], good[3]], [...good].reverse(),
    [[10, 10], [12, 10], [12, 12], [10, 12]], [[10, 10], [90, 12], [NaN, 70], [12, 68]]]) {
    assert.equal(photos.isQuad(bad, 100, 100), false);
  }
});

// ------------------------------------------------------------------ straightening

test("lays a slanted picture flat", () => {
  const quad = [[60, 50], [330, 80], [300, 270], [40, 230]];
  const photo = scene(400, 300, quad);
  const flat = photos.straighten(photo, quad, 400, 300);
  const straight = scene(400, 300, [[0, 0], [400, 0], [400, 300], [0, 300]]);
  let off = 0;
  let seen = 0;
  for (let y = 5; y < 300; y += 10) {
    for (let x = 5; x < 400; x += 10) { // the middle of each patch
      const i = (y * 400 + x) * 4;
      off += Math.abs(flat.data[i] - straight.data[i]);
      seen++;
    }
  }
  assert.ok(off / seen < 12, `off by ${off / seen} a pixel`);
});

test("finds the same spot in the picture and in the photo", () => {
  const quad = [[60, 50], [330, 80], [300, 270], [40, 230]];
  const [a, b, c, d, e, f, g, k] = photos.mapping(quad, 1, 1);
  const z = g * 0.3 + k * 0.8 + 1;
  const [x, y] = photos.placeIn(quad, [(a * 0.3 + b * 0.8 + c) / z, (d * 0.3 + e * 0.8 + f) / z]);
  assert.ok(Math.hypot(x - 0.3, y - 0.8) < 1e-9);
});

test("a quarter turn moves the bottom left to the top left", () => {
  assert.deepEqual(photos.turnQuad(["tl", "tr", "br", "bl"]), ["bl", "tl", "tr", "br"]);
});

test("knows the real shape of a puzzle photographed at an angle", () => {
  // A 70 by 50 puzzle, seen by a phone held back and tilted 35 degrees
  const tilt = 35 * Math.PI / 180;
  const quad = [[-35, -25], [35, -25], [35, 25], [-35, 25]].map(([x, y]) => {
    const depth = 90 - y * Math.sin(tilt);
    return [1200 + 0.75 * 3200 * x / depth, 1600 + 0.75 * 3200 * y * Math.cos(tilt) / depth];
  });
  assert.ok(Math.abs(photos.aspectOf(quad, 2400, 3200) - 1.4) < 0.01);
});

// ------------------------------------------------------------------ finding the edges

const TRUE = [[210, 130], [690, 150], [720, 830], [170, 800]];
const rough = TRUE.map(([x, y], i) => [x + [14, -12, 9, -15][i], y + [-10, 13, -14, 8][i]]);

test("moves rough corners on to the puzzle", () => {
  const { quad, board } = photos.snapCorners(scene(900, 1000, TRUE), rough);
  assert.ok(away(quad, TRUE) < 5, `off by ${away(quad, TRUE)}`);
  assert.ok(Math.hypot(...board.map((c, i) => c - TABLE[i])) < 8);
});

test("copes with the box lying across an edge", () => {
  const { quad } = photos.snapCorners(scene(900, 1000, TRUE, { box: [640, 300, 890, 600] }), rough);
  assert.ok(away(quad, TRUE) < 6, `off by ${away(quad, TRUE)}`);
});

test("copes with the puzzle being hard up against the rim of a tray", () => {
  const { quad } = photos.snapCorners(scene(900, 1000, TRUE, { rim: 0.05 }), rough);
  assert.ok(away(quad, TRUE) < 8, `off by ${away(quad, TRUE)}`);
});

test("leaves the corners alone when there's nothing to go on", () => {
  const grey = { data: new Uint8ClampedArray(300 * 300 * 4).fill(128), width: 300, height: 300 };
  const quad = [[50, 50], [250, 50], [250, 250], [50, 250]];
  assert.ok(away(photos.snapCorners(grey, quad).quad, quad) < 1);
});

// ------------------------------------------------------------------ missing pieces

test("finds the gaps, and only the gaps", () => {
  const [width, height] = photos.gapSize(1400, 1000, 1000);
  assert.ok(Math.abs(width * height / 1000 - 14 * 14) < 3);
  const next = random(9);
  const picture = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const paint = (x0, y0, x1, y1, colour) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) picture.data.set(colour(x, y), (y * width + x) * 4);
  };
  paint(0, 0, width, height, () => [next() * 230, next() * 200, next() * 230, 255]); // a picture has detail in it
  paint(300, 20, 400, 60, () => [...TABLE, 255]); // a beach the colour of the table goes on too far
  paint(200, 200, 230, 230, (x) => TABLE.map((c) => c - Math.abs(x - 215) * 9)); // a face fades away
  assert.deepEqual(photos.findGaps(picture, TABLE), []);

  const holes = [[100, 80], [130, 95], [400, 300]];
  for (const [x, y] of holes) paint(x - 7, y - 7, x + 7, y + 7, () => TABLE.map((c) => c * 0.95));
  const at = ([x, y]) => [x * width, y * height];
  const found = photos.findGaps(picture, TABLE).map(at);
  assert.equal(found.length, 3);
  for (const hole of holes) assert.ok(found.some((f) => Math.hypot(f[0] - hole[0], f[1] - hole[1]) < 3));
});

test("keeps the gaps Claude saw, without counting any twice", () => {
  const nothing = { width: 280, height: 140, data: new Uint8ClampedArray(280 * 140 * 4) };
  assert.deepEqual(photos.findGaps(nothing, null, [[0.5, 0.25]]), [[0.5, 0.25]]);
  for (let y = 60; y < 74; y++) for (let x = 60; x < 74; x++) nothing.data.set(TABLE, (y * 280 + x) * 4);
  const [[x, y], ...others] = photos.findGaps(nothing, TABLE, [[69 / 280, 65 / 140]]);
  assert.deepEqual([x * 280, y * 140, others.length].map(Math.round), [69, 65, 0]);
});

// ------------------------------------------------------------------ colours

test("every box colour can carry white writing", () => {
  const plain = (rgb) => ({ data: Uint8ClampedArray.from({ length: 400 }, (_, i) => [...rgb, 255][i % 4]) });
  for (const rgb of [[250, 240, 60], [120, 220, 250], [255, 90, 140], [20, 60, 30], [240, 240, 240], [0, 0, 0]]) {
    const colour = photos.boxColour(plain(rgb));
    assert.match(colour, /^#[0-9a-f]{6}$/);
    const back = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16) / 255);
    assert.ok(photos.contrastWithWhite(back) >= 5, `${rgb} became ${colour}`);
  }
  const blue = photos.boxColour(plain([40, 90, 230]));
  assert.ok(parseInt(blue.slice(5), 16) > parseInt(blue.slice(1, 3), 16), "and is still the picture's colour");
});

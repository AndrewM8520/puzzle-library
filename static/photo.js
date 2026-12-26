// Everything done to a photo that is only sums: its date, its size, straightening it, looking for
// gaps. Nothing here touches the page, so tests/photo.test.mjs can run it on its own.
//
// An "image" is what a canvas hands back: {data, width, height}, four bytes a pixel.
// A "quad" is the puzzle's four corners as [x, y], in the order top left, top right, bottom right,
// bottom left of the finished picture, whichever way up the photo was taken.

// ------------------------------------------------------------------ the date it was taken

/** "2026-12-13T14:02:11" from a JPEG or HEIC file's own record, or "" if it hasn't got one. */
export function takenAt(buffer) {
  const bytes = new Uint8Array(buffer);
  // Both kinds of file hold the same block, marked Exif. A HEIC can say "Exif" earlier too, in its
  // list of contents, so only one followed by a TIFF header counts.
  for (let i = 0; i + 14 < bytes.length; i++) {
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x78 || bytes[i + 2] !== 0x69 || bytes[i + 3] !== 0x66) continue;
    const start = i + 6;
    const order = String.fromCharCode(bytes[start], bytes[start + 1]);
    if (order !== "II" && order !== "MM") continue;
    try {
      const found = exifDate(new DataView(buffer, start), order === "II");
      if (found) return found;
    } catch { /* cut short or damaged, so keep looking */ }
  }
  return "";
}

function exifDate(view, little) {
  if (view.getUint16(2, little) !== 42) return "";
  const entries = (at) => {
    const found = {};
    for (let n = view.getUint16(at, little), i = 0; i < n; i++) {
      const entry = at + 2 + i * 12;
      found[view.getUint16(entry, little)] = view.getUint32(entry + 8, little);
    }
    return found;
  };
  const details = entries(view.getUint32(4, little))[0x8769];
  if (!details) return "";
  const at = entries(details)[0x9003]; // when the picture was taken, not when the file was changed
  if (!at) return "";
  let text = "";
  for (let i = 0; i < 19; i++) text += String.fromCharCode(view.getUint8(at + i));
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)$/.exec(text);
  if (!m) return "";
  const [, year, month, day, time] = m;
  const real = new Date(Date.UTC(year, month - 1, day));
  if (year < 1990 || real.getUTCMonth() !== month - 1 || real.getUTCDate() !== +day) return "";
  return `${year}-${month}-${day}T${time}`;
}

// ------------------------------------------------------------------ sizes

/** The largest size, up to the photo's own, that Claude looks at without shrinking it first.
 *  It answers in pixels of the image it saw, so sending exactly that keeps the corners right. */
export function sizeForClaude(width, height, maxEdge = 2576, maxTokens = 4784) {
  const patches = (n) => Math.ceil(n / 28);
  const fits = (w, h) => patches(w) * 28 <= maxEdge && patches(h) * 28 <= maxEdge
    && patches(w) * patches(h) <= maxTokens;
  if (fits(width, height)) return [width, height];
  let low = 0;
  let high = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (low + high) / 2;
    if (fits(Math.round(width * mid), Math.round(height * mid))) low = mid; else high = mid;
  }
  return [Math.max(1, Math.round(width * low)), Math.max(1, Math.round(height * low))];
}

/** Scaled down so the longer side is at most `edge`. */
export function within(width, height, edge) {
  const scale = Math.min(1, edge / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

/** For a photo that's kept whole. A long screenshot of a results page has to stay wide enough to read, so
 *  it's the shorter side that's limited, and then the whole of it to what an iPhone can handle at once. */
export function sizeToKeep(width, height, short = 2000, area = 12e6) {
  const scale = Math.min(1, short / Math.min(width, height), Math.sqrt(area / (width * height)));
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
}

export const scaleQuad = (quad, scale) => quad.map(([x, y]) => [x * scale, y * scale]);

/** Drawn in a little towards the middle, so no sliver of table shows along an edge. */
export function inset(quad, by) {
  const x = quad.reduce((sum, p) => sum + p[0], 0) / 4;
  const y = quad.reduce((sum, p) => sum + p[1], 0) / 4;
  return quad.map((p) => [p[0] + (x - p[0]) * by * 2, p[1] + (y - p[1]) * by * 2]);
}

/** Turns the picture a quarter clockwise: what was bottom left becomes top left. */
export const turnQuad = (quad) => [quad[3], quad[0], quad[1], quad[2]];

/** Four corners that go round in order without crossing or folding in, and aren't tiny. */
export function isQuad(quad, width, height) {
  if (!Array.isArray(quad) || quad.length !== 4) return false;
  if (!quad.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) return false;
  let area = 0;
  const turns = quad.map(([x, y], i) => {
    const [x1, y1] = quad[(i + 1) % 4];
    const [x2, y2] = quad[(i + 2) % 4];
    area += (x * y1 - x1 * y) / 2;
    return Math.sign((x1 - x) * (y2 - y1) - (y1 - y) * (x2 - x1));
  });
  return turns.every((t) => t === 1) && area > width * height * 0.02;
}

// ------------------------------------------------------------------ straightening

/** The sums that take a point in the finished w by h picture to where it is in the photo. */
export function mapping(quad, w, h) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const k = (dx1 * dy3 - dx3 * dy1) / det;
  return [
    (x1 - x0 + g * x1) / w, (x3 - x0 + k * x3) / h, x0,
    (y1 - y0 + g * y1) / w, (y3 - y0 + k * y3) / h, y0,
    g / w, k / h,
  ];
}

/** And back again: where a point in the photo is in the finished picture, from 0 to 1 each way. */
export function placeIn(quad, [x, y]) {
  const [a, b, c, d, e, f, g, k] = mapping(quad, 1, 1);
  const z = (d * k - e * g) * x + (b * g - a * k) * y + a * e - b * d;
  return [((e - f * k) * x + (c * k - b) * y + b * f - c * e) / z, ((f * g - d) * x + (a - c * g) * y + c * d - a * f) / z];
}

/** Cuts the quad out of the photo and lays it flat as a w by h picture. */
export function straighten(photo, quad, w, h) {
  const [a, b, c, d, e, f, g, k] = mapping(quad, w, h);
  const { data: from, width, height } = photo;
  const out = new Uint8ClampedArray(w * h * 4);
  const maxX = width - 1.001;
  const maxY = height - 1.001;
  for (let y = 0, o = 0; y < h; y++) {
    const v = y + 0.5;
    for (let x = 0; x < w; x++, o += 4) {
      const u = x + 0.5;
      const z = g * u + k * v + 1;
      const px = Math.min(maxX, Math.max(0, (a * u + b * v + c) / z - 0.5));
      const py = Math.min(maxY, Math.max(0, (d * u + e * v + f) / z - 0.5));
      const ix = px | 0, iy = py | 0, fx = px - ix, fy = py - iy;
      const i = (iy * width + ix) * 4, j = i + width * 4;
      for (let n = 0; n < 3; n++) {
        const top = from[i + n] + (from[i + 4 + n] - from[i + n]) * fx;
        const low = from[j + n] + (from[j + 4 + n] - from[j + n]) * fx;
        out[o + n] = top + (low - top) * fy;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

const length = ([x0, y0], [x1, y1]) => Math.hypot(x1 - x0, y1 - y0);

/** How wide the real puzzle is for its height. Measuring the quad alone gets this wrong when the
 *  photo is taken at an angle, because the far side looks shorter. The lens is taken to be an
 *  ordinary phone's, and the centre of the photo to be where it was pointing. */
export function aspectOf(quad, width, height, lens = 0.75) {
  const flat = (length(quad[0], quad[1]) + length(quad[3], quad[2]))
    / (length(quad[0], quad[3]) + length(quad[1], quad[2]));
  const focal = lens * Math.max(width, height);
  const centred = quad.map(([x, y]) => [(x - width / 2) / focal, (y - height / 2) / focal]);
  const [a, b, , d, e, , g, k] = mapping(centred, 1, 1);
  const aspect = Math.hypot(a, d, g) / Math.hypot(b, e, k);
  // Far from the plain measurement means the corners are odd, not the angle.
  return aspect > flat / 1.4 && aspect < flat * 1.4 ? aspect : flat;
}

// ------------------------------------------------------------------ finding the edges exactly

function pixel({ data, width, height }, x, y) {
  const ix = Math.min(width - 1, Math.max(0, Math.round(x)));
  const iy = Math.min(height - 1, Math.max(0, Math.round(y)));
  const i = (iy * width + ix) * 4;
  return [data[i], data[i + 1], data[i + 2]];
}

/** How far apart two colours look, forgiving a shadow or a lamp more than a change of colour. */
function difference(a, b) {
  const light = (a[0] + a[1] + a[2] - b[0] - b[1] - b[2]) / 3;
  const dr = a[0] - b[0] - light, dg = a[1] - b[1] - light, db = a[2] - b[2] - light;
  return Math.sqrt(light * light * 0.35 + (dr * dr + dg * dg + db * db) * 1.6);
}

/** The shade that turns up most, averaged with the ones close to it. */
function commonest(colours) {
  let most = [];
  for (const c of colours) {
    const near = colours.filter((other) => difference(c, other) < 14);
    if (near.length > most.length) most = near;
  }
  return [0, 1, 2].map((n) => most.reduce((sum, c) => sum + c[n], 0) / most.length);
}

function crossing([p, q], [r, s]) {
  const ax = q[0] - p[0], ay = q[1] - p[1], bx = s[0] - r[0], by = s[1] - r[1];
  const det = ax * by - ay * bx;
  const t = ((r[0] - p[0]) * by - (r[1] - p[1]) * bx) / det;
  return [p[0] + ax * t, p[1] + ay * t];
}

/** Moves roughly right corners on to the puzzle's real edges.
 *
 *  The table is one colour and the puzzle isn't, so each side moves to where the table stops. When
 *  the puzzle is pushed up against the rim of a tray there's no table to see, but the rim looks the
 *  same all the way along and a picture doesn't, so that works as well. The box often covers part of
 *  a side: that part counts for little and the rest decides.
 *
 *  Give it a photo about 1200 pixels long: more is slower and no better.
 *  Returns {quad, board}: the better corners, and the table's colour, or null if there's no telling. */
export function snapCorners(photo, rough, reach = 0.04) {
  const { width, height } = photo;
  let quad = rough;
  let board = null;
  for (const part of [reach, reach * 0.4]) {
    const far = Math.round(part * Math.max(width, height));
    const sides = quad.map((from, i) => {
      const to = quad[(i + 1) % 4];
      const len = length(from, to);
      return { from, to, len, out: [(to[1] - from[1]) / len, (from[0] - to[0]) / len] };
    });
    const outside = [];
    for (const { from, to, out } of sides) {
      for (let i = 1; i < 20; i++) {
        for (const d of [0.4, 0.7, 1]) {
          const x = from[0] + (to[0] - from[0]) * i / 20 + out[0] * far * d;
          const y = from[1] + (to[1] - from[1]) * i / 20 + out[1] * far * d;
          if (x >= 0 && y >= 0 && x < width && y < height) outside.push(pixel(photo, x, y));
        }
      }
    }
    if (outside.length < 60) return { quad: rough, board: null };
    board = commonest(outside);
    quad = moveSides(photo, sides, board, far) || quad;
  }
  const limit = reach * 2 * Math.max(width, height);
  const sensible = isQuad(quad, width, height) && quad.every((p, i) => length(p, rough[i]) < limit);
  return { quad: sensible ? quad : rough, board };
}

function moveSides(photo, sides, board, far) {
  const SAMPLES = 40; // places along a side
  const BAND = 4; // pixels averaged together, going outwards
  const OUTER = 3; // bands looked at outside the line
  const inner = Math.round(Math.max(photo.width, photo.height) * 0.035 / BAND); // and inside it
  const like = (r, g, b, c) => {
    const d = difference([r, g, b], c) / 40;
    return d < 1 ? 1 - d : 0;
  };

  const lines = sides.map(({ from, to, out }) => {
    // The colours round this side: strip[s][i] is BAND pixels ending i - before out from the line
    const before = far + (inner + 1) * BAND;
    const size = before + far + (OUTER + 1) * BAND;
    const strip = [];
    const table = []; // how much each of those looks like the table
    for (let s = 0; s < SAMPLES; s++) {
      const t = 0.03 + 0.94 * s / (SAMPLES - 1);
      const x = from[0] + (to[0] - from[0]) * t, y = from[1] + (to[1] - from[1]) * t;
      const raw = [];
      for (let i = 0; i < size; i++) raw.push(pixel(photo, x + out[0] * (i - before), y + out[1] * (i - before)));
      const colours = new Float32Array(size * 3);
      const likes = new Float32Array(size);
      for (let i = BAND - 1; i < size; i++) {
        for (let n = 0; n < 3; n++) {
          let sum = 0;
          for (let j = 0; j < BAND; j++) sum += raw[i - j][n];
          colours[i * 3 + n] = sum / BAND;
        }
        likes[i] = like(colours[i * 3], colours[i * 3 + 1], colours[i * 3 + 2], board);
      }
      strip.push(colours);
      table.push(likes);
    }

    // How much one band looks like the table, or (as far as `trust` allows) the same all the way
    // along. Samples count as much as `weights` says, and `each` collects the answer for each one.
    const places = new Int32Array(SAMPLES);
    const plainness = (shift, weights, trust, each) => {
      let r = 0, g = 0, b = 0, sum = 0;
      for (let s = 0; s < SAMPLES; s++) {
        const i = (places[s] + shift) * 3;
        r += strip[s][i] * weights[s];
        g += strip[s][i + 1] * weights[s];
        b += strip[s][i + 2] * weights[s];
        sum += weights[s];
      }
      const usual = [r / sum, g / sum, b / sum];
      let total = 0;
      for (let s = 0; s < SAMPLES; s++) {
        const i = places[s] + shift, c = strip[s];
        const plain = Math.max(table[s][i], trust * like(c[i * 3], c[i * 3 + 1], c[i * 3 + 2], usual));
        if (each) each[s] += plain / OUTER;
        total += plain * weights[s];
      }
      return total / sum;
    };

    const evenly = new Float32Array(SAMPLES).fill(1);
    // Either the table stops here, or (when the puzzle is hard up against the rim) something plain does.
    const drop = (trust) => {
      const outside = new Float32Array(SAMPLES);
      for (let n = 1; n <= OUTER; n++) plainness(n * BAND + 1, evenly, trust, outside);
      const covered = outside.reduce((sum, w) => sum + w, 0) / SAMPLES;
      if (covered < 0.1) return 0;
      let inside = 0;
      for (let n = 0; n < inner; n++) inside = Math.max(inside, plainness(-1 - n * BAND, outside, trust, null));
      return covered * (1 - inside);
    };
    const score = (a, b) => {
      for (let s = 0; s < SAMPLES; s++) {
        places[s] = Math.round(before + a + (b - a) * (0.03 + 0.94 * s / (SAMPLES - 1)));
      }
      const moved = (a * a + b * b) / (2 * far * far);
      return Math.max(drop(0), drop(1)) * (1 - 0.6 * moved);
    };
    // Every fourth position first, then closer in on the best of those
    let best = { score: 0, a: 0, b: 0 };
    const search = (a0, b0, spread, step) => {
      for (let a = Math.max(-far, a0 - spread); a <= Math.min(far, a0 + spread); a += step) {
        for (let b = Math.max(-far, b0 - spread); b <= Math.min(far, b0 + spread); b += step) {
          const got = score(a, b);
          if (got > best.score) best = { score: got, a, b };
        }
      }
    };
    search(0, 0, far, 4);
    search(best.a, best.b, 3, 1);
    // Nothing that looks like an edge, so leave this side where it was.
    const { a, b } = best.score > 0.15 ? best : { a: 0, b: 0 };
    return [
      [from[0] + out[0] * a, from[1] + out[1] * a],
      [to[0] + out[0] * b, to[1] + out[1] * b],
    ];
  });
  const corners = lines.map((line, i) => crossing(lines[(i + 3) % 4], line));
  return corners.flat().every(Number.isFinite) ? corners : null;
}

// ------------------------------------------------------------------ missing pieces

/** Where pieces are missing from a straightened picture, as [across, down] from 0 to 1.
 *
 *  A gap shows the table: a plain patch in the table's colour, about the size of a piece, that stops
 *  sharply all the way round. Skin and sand can be the same colour, but they fade or carry on.
 *  `small` is the picture shrunk to gapSize(), which makes a piece 14 pixels wide.
 *
 *  This finds about half of them and is seldom wrong. `known` are the ones Claude saw, which are kept. */
export function findGaps(small, board, known = []) {
  const { data, width, height } = small;
  const RADIUS = 3;
  const PIECE = 14 * 14;
  const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const disc = [];
  for (let y = -RADIUS; y <= RADIUS; y++) {
    for (let x = -RADIUS; x <= RADIUS; x++) if (x * x + y * y <= RADIUS * RADIUS + 1) disc.push((y * width + x) * 4);
  }
  const apart = (at, r, g, b) => Math.hypot(data[at] - r, data[at + 1] - g, data[at + 2] - b);

  /** The colour just around a place, and how far from plain it is. */
  const patch = (x, y) => {
    const at = (y * width + x) * 4;
    let r = 0, g = 0, b = 0, rough = 0;
    for (const d of disc) {
      r += data[at + d];
      g += data[at + d + 1];
      b += data[at + d + 2];
    }
    r /= disc.length;
    g /= disc.length;
    b /= disc.length;
    for (const d of disc) rough += apart(at + d, r, g, b);
    return { x, y, r, g, b, rough: rough / disc.length };
  };

  /** Spreads out from a place for as long as the colour stays the same. Gives the middle of what it
   *  covered, its size in pieces, how much of it is along the picture's edge, and how much of its rim
   *  is a sharp change. `covered` is every pixel of it. */
  const seen = new Int32Array(width * height); // which spread last reached each pixel
  let spreads = 0;
  const spread = ({ x, y, r, g, b }) => {
    const mark = ++spreads;
    const covered = [y * width + x];
    seen[covered[0]] = mark;
    let edge = 0, rim = 0, sharp = 0, sumX = 0, sumY = 0;
    for (let i = 0; i < covered.length && covered.length <= PIECE * 2; i++) {
      const px = covered[i] % width, py = Math.floor(covered[i] / width);
      if (px < 2 || py < 2 || px >= width - 2 || py >= height - 2) edge++;
      for (const [dx, dy] of SIDES) {
        const nx = px + dx, ny = py + dy, next = ny * width + nx;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height || seen[next] === mark || apart(next * 4, r, g, b) > 30) continue;
        seen[next] = mark;
        covered.push(next);
      }
    }
    for (const at of covered) {
      const px = at % width, py = Math.floor(at / width);
      sumX += px;
      sumY += py;
      for (const [dx, dy] of SIDES) {
        const nx = px + dx * 3, ny = py + dy * 3, beyond = ny * width + nx;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (seen[at + dy * width + dx] === mark || seen[beyond] === mark) continue;
        rim++;
        if (apart(beyond * 4, r, g, b) > 38) sharp++;
      }
    }
    const n = covered.length;
    return { x: sumX / n, y: sumY / n, size: n / PIECE, edge, sharp: rim ? sharp / rim : 0, covered };
  };

  const gaps = known.map(([x, y]) => ({ x: x * width, y: y * height }));
  // A dark table looks like any dark part of the picture, so there's no telling.
  const table = board ? board[0] + board[1] + board[2] : 0;
  if (table > 120) {
    const plain = [];
    for (let y = RADIUS; y < height - RADIUS; y++) {
      for (let x = RADIUS; x < width - RADIUS; x++) {
        const place = patch(x, y);
        const light = (place.r + place.g + place.b) / table;
        const tint = Math.hypot(place.r - board[0] * light, place.g - board[1] * light, place.b - board[2] * light);
        if (place.rough < 9.5 && light > 0.75 && light < 1.35 && tint < 16 * light) plain.push(place);
      }
    }
    plain.sort((a, b) => a.rough - b.rough);
    const done = new Uint8Array(width * height);
    for (const place of plain) {
      if (done[place.y * width + place.x]) continue;
      const gap = spread(place);
      for (const at of gap.covered) done[at] = 1;
      if (gap.size > 0.4 && gap.size < 1.5 && gap.sharp >= 0.85 && gap.edge < 9
        && gaps.every((g) => Math.hypot(g.x - gap.x, g.y - gap.y) > 10)) gaps.push(gap);
    }
  }
  return gaps.map(({ x, y }) => [x / width, y / height]);
}

export function gapSize(width, height, pieces) {
  const scale = 14 / Math.sqrt(width * height / pieces);
  return [Math.round(width * scale), Math.round(height * scale)];
}

// ------------------------------------------------------------------ the colour of its box

/** The picture's strongest colour, dark enough for white writing, as "#rrggbb". */
export function boxColour({ data }) {
  const hues = Array.from({ length: 12 }, () => ({ weight: 0, x: 0, y: 0, colour: 0 }));
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const max = Math.max(r, g, b), range = max - Math.min(r, g, b);
    if (range < 24) continue;
    const hue = max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range;
    const turn = (hue + 6) % 6;
    const weight = range / max * Math.sqrt(range);
    const bin = hues[Math.floor(turn * 2) % 12];
    bin.weight += weight;
    bin.x += Math.cos(turn * Math.PI / 3) * weight;
    bin.y += Math.sin(turn * Math.PI / 3) * weight;
    bin.colour += range / max * weight;
  }
  const top = hues.reduce((a, b) => (b.weight > a.weight ? b : a));
  if (!top.weight) return "#5a4b66";
  const hue = (Math.atan2(top.y, top.x) / (Math.PI / 3) + 6) % 6;
  const strength = Math.min(0.72, Math.max(0.38, top.colour / top.weight));
  for (let light = 0.46; ; light -= 0.01) {
    const rgb = [0, 8, 4].map((n) => {
      const k = (n + hue * 2) % 12;
      return light - strength * light * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    });
    if (contrastWithWhite(rgb) >= 5.5) return "#" + rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
  }
}

export function contrastWithWhite(rgb) {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

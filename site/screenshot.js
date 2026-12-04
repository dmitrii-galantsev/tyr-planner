// Reads a build from a screenshot of Tyr's Tech Tree screen (loadout editor, Tech Tree tab): the lit
// talent tiles (white = maxed, lavender = partly filled, read from their "points / max" digits), the chosen
// keystone, and the component and shell icons under the tree. Shapes are compared with signatures of the
// planner's copies of the game's art (images/signatures.js, written by scripts/signatures.py).
// No DOM: it takes RGBA pixels ({ width, height, data }), so scripts/check.mjs runs it in Node.

// Tech tree geometry, measured in a 1288 x 811 window where a talent tile is 73 x 53 px. Tiles and rows
// scale with the window's height; tiers spread with its width, so the tier spacing is measured per image.
const TILE = { w: 73, col: 115, row: 97.33, aspect: 1288 / 811 };
const MAX_TIER = 5; // normal talents sit in tiers 0-5, keystones to the right
const COLOR = { maxed: [231, 231, 255], partial: [134, 143, 191], slot: [61, 71, 102] };
const TOLERANCE = { maxed: 45, partial: 40, slot: 22 };
const KEYSTONE_SPLIT = 1.77; // keystone centres sit about 1.12 and 2.42 rows below the first row's top
const NOT_A_TREE = 'No Tyr tech tree found in the image. Screenshot the loadout screen with the Tech Tree tab open.';

const fail = (message, extra) => Object.assign(new Error(message), extra);

function normalize(v) {
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let norm = 0;
  for (let i = 0; i < v.length; i++) { v[i] -= mean; norm += v[i] * v[i]; }
  if (!norm) return null;
  norm = Math.sqrt(norm);
  for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

// Ink (0..1, w x h) cropped to its bounding box, centred in a square and averaged down to size x size.
// Same steps as signature() in scripts/signatures.py.
function signature(ink, w, h, size, threshold = 0.35) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (ink[y * w + x] <= threshold) continue;
      n++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (n < 4) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, side = Math.max(bw, bh);
  const top = Math.floor((side - bh) / 2), left = Math.floor((side - bw) / 2);
  const out = new Float32Array(size * size);
  for (let i = 0; i < size; i++) {
    const sy0 = Math.floor(i * side / size), sy1 = Math.max(sy0 + 1, Math.floor((i + 1) * side / size));
    for (let j = 0; j < size; j++) {
      const sx0 = Math.floor(j * side / size), sx1 = Math.max(sx0 + 1, Math.floor((j + 1) * side / size));
      let sum = 0;
      for (let y = sy0; y < sy1; y++) {
        const yy = y - top;
        if (yy < 0 || yy >= bh) continue;
        for (let x = sx0; x < sx1; x++) {
          const xx = x - left;
          if (xx >= 0 && xx < bw) sum += ink[(y0 + yy) * w + x0 + xx];
        }
      }
      out[i * size + j] = sum / ((sy1 - sy0) * (sx1 - sx0));
    }
  }
  return normalize(out);
}

const prepared = new WeakMap();
function prepare(signatures) {
  let ready = prepared.get(signatures);
  if (ready) return ready;
  const size = signatures.size;
  const vec = (b64) => normalize(Float32Array.from(atob(b64), (c) => c.charCodeAt(0)));
  const group = (name) => new Map(Object.entries(signatures[name] ?? {}).map(([id, b64]) => [id, vec(b64)]).filter(([, v]) => v));
  ready = { size, talents: group('talents'), components: group('components'), ammo: group('ammo'), digits: group('digits') };
  prepared.set(signatures, ready);
  return ready;
}

class Picture {
  constructor({ width, height, data }) {
    this.w = width;
    this.h = height;
    this.data = data;
    this.lum = new Float32Array(width * height);
    for (let i = 0, p = 0; i < this.lum.length; i++, p += 4) this.lum[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }

  at(x, y) {
    x = Math.min(this.w - 1, Math.max(0, x));
    y = Math.min(this.h - 1, Math.max(0, y));
    return this.lum[y * this.w + x];
  }

  // Bounding boxes of 4-connected areas whose colour is within tolerance of color.
  blobs(color, tolerance) {
    const { w, h, data } = this;
    const mask = new Uint8Array(w * h);
    const t2 = tolerance * tolerance;
    for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
      const dr = data[p] - color[0], dg = data[p + 1] - color[1], db = data[p + 2] - color[2];
      mask[i] = dr * dr + dg * dg + db * db < t2 ? 1 : 0;
    }
    const stack = (this.stack ??= new Int32Array(w * h));
    const out = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      let sp = 0, count = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
      stack[sp++] = i;
      mask[i] = 0;
      while (sp) {
        const p = stack[--sp];
        const x = p % w, y = (p - x) / w;
        count++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (x > 0 && mask[p - 1]) { mask[p - 1] = 0; stack[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1]) { mask[p + 1] = 0; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w]) { mask[p - w] = 0; stack[sp++] = p - w; }
        if (y < h - 1 && mask[p + w]) { mask[p + w] = 0; stack[sp++] = p + w; }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw >= 10 && bh >= 10) out.push({ x: x0, y: y0, w: bw, h: bh, fill: count / (bw * bh) });
    }
    return out;
  }

  // Tile background: median brightness along its left and top edges, just inside the border.
  background(x, y, w, h) {
    const values = [];
    const xi = Math.round(x + 2), yi = Math.round(y + 2);
    for (let yy = yi; yy < y + h - 2; yy++) values.push(this.at(xi, yy));
    for (let xx = xi; xx < x + w * 0.6; xx++) values.push(this.at(xx, yi));
    values.sort((a, b) => a - b);
    return values[values.length >> 1] ?? 0;
  }

  // Bilinear brightness at a fractional position.
  sample(x, y) {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const a = this.at(x0, y0), b = this.at(x0 + 1, y0), c = this.at(x0, y0 + 1), d = this.at(x0 + 1, y0 + 1);
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }

  // Like ink(), resampled f times finer: small digits keep their shape better when thresholded.
  fineInk(x, y, w, h, bg, f) {
    const cw = Math.max(1, Math.round(w * f)), ch = Math.max(1, Math.round(h * f));
    const ink = new Float32Array(cw * ch);
    let max = 1;
    for (let j = 0; j < ch; j++) {
      for (let i = 0; i < cw; i++) {
        const d = Math.abs(this.sample(x + (i + 0.5) / f - 0.5, y + (j + 0.5) / f - 0.5) - bg);
        ink[j * cw + i] = d;
        if (d > max) max = d;
      }
    }
    for (let i = 0; i < ink.length; i++) ink[i] /= max;
    return { ink, w: cw, h: ch };
  }

  // Median colour along a tile's left and top edges, just inside: what the tile is filled with.
  edgeColor(x, y, w, h) {
    const inset = Math.max(2, Math.round(0.05 * w));
    const xs = [], ys = [];
    for (let yy = Math.round(y + inset); yy < y + h - inset; yy++) ys.push([Math.round(x + inset), yy]);
    for (let xx = Math.round(x + inset); xx < x + w * 0.6; xx++) xs.push([xx, Math.round(y + inset)]);
    const channel = (c) => [...xs, ...ys].map(([px, py]) => {
      const cx = Math.min(this.w - 1, Math.max(0, px)), cy = Math.min(this.h - 1, Math.max(0, py));
      return this.data[(cy * this.w + cx) * 4 + c];
    }).sort((a, b) => a - b);
    return [0, 1, 2].map((c) => { const v = channel(c); return v[v.length >> 1] ?? 0; });
  }

  median(x, y, w, h) {
    const values = [];
    for (let j = Math.floor(y); j < y + h; j++) for (let i = Math.floor(x); i < x + w; i++) values.push(this.at(i, j));
    values.sort((a, b) => a - b);
    return values[values.length >> 1] ?? 0;
  }

  // Distance from bg, scaled to 0..1, over a rectangle.
  ink(x, y, w, h, bg) {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const cw = Math.max(1, Math.floor(x + w) - x0), ch = Math.max(1, Math.floor(y + h) - y0);
    const ink = new Float32Array(cw * ch);
    let max = 1;
    for (let j = 0; j < ch; j++) {
      for (let i = 0; i < cw; i++) {
        const d = Math.abs(this.at(x0 + i, y0 + j) - bg);
        ink[j * cw + i] = d;
        if (d > max) max = d;
      }
    }
    for (let i = 0; i < ink.length; i++) ink[i] /= max;
    return { ink, w: cw, h: ch };
  }
}

// 4-connected parts of an ink image above threshold, top to bottom, each as its own ink image.
function parts(img, threshold) {
  const { ink, w, h } = img;
  const label = new Int32Array(w * h).fill(-1);
  const found = [];
  for (let start = 0; start < ink.length; start++) {
    if (ink[start] <= threshold || label[start] >= 0) continue;
    const id = found.length;
    const pixels = [start];
    label[start] = id;
    for (let k = 0; k < pixels.length; k++) {
      const p = pixels[k], x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q >= 0 && q < ink.length && label[q] < 0 && ink[q] > threshold) { label[q] = id; pixels.push(q); }
      }
    }
    let y0 = h, y1 = 0;
    for (const p of pixels) { const y = Math.floor(p / w); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const own = new Float32Array(ink.length);
    for (const p of pixels) own[p] = ink[p];
    found.push({ y: y0, height: y1 - y0 + 1, img: { ink: own, w, h } });
  }
  return found.sort((a, b) => a.y - b.y);
}

const best = (sig, map) => {
  let top = { id: null, score: -1 };
  if (!sig) return top;
  for (const [id, ref] of map) {
    const score = dot(sig, ref);
    if (score > top.score) top = { id, score };
  }
  return top;
};

// Tier spacing from the lit tiles' offsets from tier 0: each tier assignment that puts every tile within
// 0.15 tier of a whole tier gives a least-squares spacing, and the one nearest the full-window estimate
// (115/73 tile widths at 1288 x 811, scaled by the aspect ratio: 1.75 at 16:9) wins. Only when no tile is
// past tier 0 is the estimate used as is.
function tierSpacing(offsets, tw, aspect) {
  const estimate = (TILE.col / TILE.w) * tw * (aspect / TILE.aspect);
  const far = offsets.filter((o) => o > 0.5 * tw);
  if (!far.length) return estimate;
  const fits = new Map();
  for (let col = 1.2 * tw; col <= 2.6 * tw; col += 0.25) {
    const tiers = far.map((o) => Math.round(o / col));
    if (Math.max(...tiers) > MAX_TIER || far.some((o, i) => Math.abs(o / col - tiers[i]) > 0.15)) continue;
    const key = tiers.join();
    if (fits.has(key)) continue;
    fits.set(key, far.reduce((s, o, i) => s + o * tiers[i], 0) / tiers.reduce((s, t) => s + t * t, 0));
  }
  let pick = null;
  for (const col of fits.values()) if (pick == null || Math.abs(col - estimate) < Math.abs(pick - estimate)) pick = col;
  return pick;
}

const near = (rgb, color, tolerance) => (rgb[0] - color[0]) ** 2 + (rgb[1] - color[1]) ** 2 + (rgb[2] - color[2]) ** 2 < tolerance ** 2;

// Ranks for partly filled talents: each tile's digit scores, and with a keystone the normal talents
// must add up to exactly 30 points, so the best-scoring combination with that sum wins.
function chooseRanks(tiles, target) {
  const pickBest = () => tiles.map((t) => t.options.reduce((a, b) => (b.score > a.score ? b : a)).digit);
  if (target == null || tiles.length > 8) return { ranks: pickBest(), consistent: target == null };
  let best = null, bestScore = -Infinity;
  const pick = [];
  const walk = (i, sum, score) => {
    if (sum > target) return;
    if (i === tiles.length) {
      if (sum === target && score > bestScore) { bestScore = score; best = pick.slice(); }
      return;
    }
    for (const o of tiles[i].options) { pick[i] = o.digit; walk(i + 1, sum + o.digit, score + o.score); }
  };
  walk(0, 0, 0);
  return best ? { ranks: best, consistent: true } : { ranks: pickBest(), consistent: false };
}

export function readScreenshot(index, image, signatures) {
  const sigs = prepare(signatures);
  const pic = new Picture(image);
  const sig = (img, threshold) => signature(img.ink, img.w, img.h, sigs.size, threshold);

  // 1. Lit talent tiles, about 1.38 times wider than tall; keystone tiles are the same shape, ~1.8x larger.
  // These only set the scale, the grid and the tank: every node's state is checked again in step 4.
  const lit = [];
  for (const kind of ['maxed', 'partial']) {
    for (const b of pic.blobs(COLOR[kind], TOLERANCE[kind])) {
      if (b.h >= 12 && b.w / b.h > 1.25 && b.w / b.h < 1.5 && b.fill > 0.45) lit.push({ ...b, kind });
    }
  }
  if (!lit.length) throw fail(NOT_A_TREE, { noBuild: true });
  const widths = lit.map((b) => b.w).sort((a, b) => a - b);
  const tw = widths[widths.length >> 1];
  const normal = lit.filter((b) => Math.abs(b.w - tw) < 0.15 * tw);
  const keystoneTiles = lit.filter((b) => b.w > 1.5 * tw && b.w < 2.2 * tw);
  if (normal.length < 2) throw fail(NOT_A_TREE, { noBuild: true });
  if (tw < 40) throw fail(`The screenshot is too small to read: talent tiles are ${tw} px wide and need at least 40. Use a full-size screenshot.`);
  const th = normal.map((b) => b.h).sort((a, b) => a - b)[normal.length >> 1];

  // 2. Grid. Points must start in the first tier, so the leftmost lit tile is in tier 0. Which row the
  // topmost lit tile is in is settled together with the tank below. Spacing comes from the tile size,
  // then from the tiles themselves when they span more than one tier or row.
  const x0 = Math.min(...normal.map((b) => b.x));
  const yTop = Math.min(...normal.map((b) => b.y));
  let col = tierSpacing(normal.map((b) => b.x - x0), tw, pic.w / pic.h), row = TILE.row * tw / TILE.w;
  if (col == null) throw fail(NOT_A_TREE, { noBuild: true });
  for (const b of normal) {
    b.tier = Math.round((b.x - x0) / col);
    b.rel = Math.round((b.y - yTop) / row);
    if (Math.abs((b.x - x0) / col - b.tier) > 0.2 || Math.abs((b.y - yTop) / row - b.rel) > 0.2) throw fail(NOT_A_TREE, { noBuild: true });
  }
  const spread = (key, pos, origin) => {
    const used = normal.filter((b) => b[key] > 0);
    return used.length ? used.reduce((s, b) => s + (b[pos] - origin), 0) / used.reduce((s, b) => s + b[key], 0) : null;
  };
  col = spread('tier', 'x', x0) ?? col;
  row = spread('rel', 'y', yTop) ?? row;
  const iconOf = (x, y, w, h) => sig(pic.ink(x + 0.07 * w, y + 0.075 * h, 0.59 * w, 0.59 * w, pic.background(x, y, w, h)));
  for (const b of normal) b.sig = iconOf(b.x, b.y, b.w, b.h);
  const cells = new Map();
  const cell = (tier, rowIndex) => {
    const key = `${tier},${rowIndex}`;
    if (!cells.has(key)) cells.set(key, iconOf(x0 + tier * col, yTop + rowIndex * row, tw, th));
    return cells.get(key);
  };

  // 3. Tank: the tree whose icons match best, every node counted, lit or not.
  const maxRel = Math.max(...normal.map((b) => b.rel));
  const fits = [];
  for (const vehicle of index.vehicles) {
    const tree = index.talentTreeById.get(vehicle.id);
    if (!tree) continue;
    const nodes = tree.nodes.filter((n) => !n.isKeystone);
    const at = new Set(nodes.map((n) => `${n.tier},${n.row}`));
    for (let k = 0; k + maxRel <= 3; k++) {
      if (normal.some((b) => !at.has(`${b.tier},${b.rel + k}`))) continue;
      let total = 0, counted = 0;
      for (const n of nodes) {
        const tile = normal.find((b) => b.tier === n.tier && b.rel + k === n.row);
        const seen = tile ? tile.sig : cell(n.tier, n.row - k);
        const ref = sigs.talents.get(n.talentId);
        if (seen && ref) { total += dot(seen, ref); counted++; }
      }
      if (counted) fits.push({ vehicle, tree, nodes, k, score: total / counted });
    }
  }
  fits.sort((a, b) => b.score - a.score);
  const fit = fits[0];
  if (!fit || fit.score < 0.5 || (fits[1] && fit.score - fits[1].score < 0.15)) {
    throw fail('Found a tech tree but could not tell which tank it belongs to. Use a sharper, full-size screenshot.');
  }
  const { vehicle, tree, nodes, k } = fit;
  const warnings = [];
  const yRow0 = yTop - k * row;

  // 4. Every node's state from the colour it is filled with: white is maxed, lavender is partly filled.
  const talentPoints = {};
  const partial = [];
  let maxedSum = 0;
  for (const node of nodes) {
    const x = x0 + node.tier * col, y = yRow0 + node.row * row;
    const detected = normal.find((b) => b.tier === node.tier && b.rel + k === node.row);
    const fillColor = pic.edgeColor(x, y, tw, th);
    const kind = detected?.kind ?? (near(fillColor, COLOR.maxed, 50) ? 'maxed' : near(fillColor, COLOR.partial, 45) ? 'partial' : null);
    if (kind === 'maxed') {
      talentPoints[node.talentId] = node.maxPoints;
      maxedSum += node.maxPoints;
    } else if (kind === 'partial') {
      partial.push({ node, x, y });
    }
  }

  // 5. Partly filled tiles show "points / max". Digits are read at about 90 px tile width.
  const f = Math.max(1, 90 / tw);
  const digitScores = (glyph, allowed) => {
    const s = glyph && sig(glyph.img, 0.3);
    return allowed.map((digit) => ({ digit, score: s ? dot(s, sigs.digits.get(String(digit))) : 0 }));
  };
  for (const p of partial) {
    const max = p.node.maxPoints;
    const area = { x: p.x + 0.74 * tw, y: p.y + 0.02 * th, w: 0.24 * tw, h: 0.68 * th };
    const glyphs = parts(pic.fineInk(area.x, area.y, area.w, area.h, pic.median(area.x, area.y, area.w, area.h), f), 0.45)
      .filter((g) => g.height >= 0.12 * th * f);
    p.options = max <= 2 ? [{ digit: 1, score: 1 }] : digitScores(glyphs[0], Array.from({ length: max - 1 }, (_, i) => i + 1));
    const shown = digitScores(glyphs[1], [1, 2, 3, 4, 5]).reduce((a, b) => (b.score > a.score ? b : a));
    if (glyphs[1] && shown.digit !== max) warnings.push(`check ${index.talentById.get(p.node.talentId).name}`);
  }

  // 6. Keystone: the lit large tile, by its icon, or failing that by which of the two it is.
  const keystones = tree.nodes.filter((n) => n.isKeystone).sort((a, b) => a.row - b.row);
  let keystoneId = null;
  if (keystoneTiles.length && keystones.length) {
    const t = keystoneTiles[0];
    const seen = sig(pic.ink(t.x + 0.12 * t.w, t.y + 0.12 * t.h, 0.76 * t.w, 0.76 * t.h, pic.background(t.x, t.y, t.w, t.h)));
    const byIcon = best(seen, new Map(keystones.map((n) => [n.talentId, sigs.talents.get(n.talentId)]).filter(([, v]) => v)));
    const below = (t.y + t.h / 2 - yRow0) / row > KEYSTONE_SPLIT;
    keystoneId = byIcon.score >= 0.6 ? byIcon.id : keystones[Math.min(keystones.length - 1, below ? 1 : 0)].talentId;
  }
  const { ranks, consistent } = chooseRanks(partial, keystoneId ? 30 - maxedSum : null);
  partial.forEach((p, i) => { talentPoints[p.node.talentId] = ranks[i]; });
  if (keystoneId) talentPoints[keystoneId] = 1;
  if (!consistent) warnings.push('the ranks read do not add up to 30 points: check them');

  // 7. Components and shells: the square slots in a row under the tree, left to right.
  const slots = pic.blobs(COLOR.slot, TOLERANCE.slot)
    .filter((b) => b.w / b.h > 0.85 && b.w / b.h < 1.18 && b.w > 0.55 * tw && b.w < 0.85 * tw && b.y > yRow0 + 3.6 * row);
  const rowY = slots.length ? slots.map((b) => b.y).sort((a, b) => a - b)[slots.length >> 1] : 0;
  const componentIds = [];
  const shells = [];
  for (const b of slots.filter((s) => Math.abs(s.y - rowY) < 0.2 * tw).sort((a, c) => a.x - c.x)) {
    const seen = sig(pic.ink(b.x + 0.1 * b.w, b.y + 0.1 * b.h, 0.8 * b.w, 0.8 * b.h, pic.background(b.x, b.y, b.w, b.h)));
    const component = best(seen, sigs.components);
    const shell = best(seen, sigs.ammo);
    const top = component.score >= shell.score ? { ...component, kind: 'component' } : { ...shell, kind: 'shell' };
    if (top.score < 0.6) {
      if (seen) warnings.push('a component or shell was not recognised');
      continue;
    }
    if (top.kind === 'component' && index.componentById.has(top.id)) componentIds.push(top.id);
    if (top.kind === 'shell' && index.ammoById.has(top.id)) shells.push(top.id);
  }
  if (!slots.length) warnings.push('components and shells were not in the screenshot');
  const defaults = vehicle.loadout.defaultAmmoIds;
  const selection = {
    vehicleId: vehicle.id,
    ammoIds: [defaults[0], shells[0] ?? defaults[1], shells[1] ?? defaults[2]],
    componentIds: Array.from({ length: vehicle.loadout.componentSlotCount }, (_, i) => componentIds[i] ?? ''),
    talentPoints,
    previewAmmoSlot: 0,
  };
  return { selection, name: '', warnings };
}

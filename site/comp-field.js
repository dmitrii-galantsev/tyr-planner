// Team comps as a field on the light / medium / heavy triangle: every team of `size` tanks is a point (how many
// light, medium and heavy it had). The field is a soft blur of those points: brightness is how common a mix is,
// colour is your win rate with it (red below 50%, grey at 50%, blue above). Two markers show the average mix:
// a ring for all the matches shown and a dot for the latest 20, with an arrow between them when they differ.
import { el } from './dom.js';
import { hover, pct } from './charts.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};
// the chart palette (style.css --chart-win / --chart-loss / --chart-none), as numbers for the canvas
const WIN = [0x33, 0x8c, 0xed], LOSS = [0xeb, 0x62, 0x63], MID = [0x5c, 0x64, 0x79];
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rateRGB = (r) => (r == null ? MID : r >= 0.5 ? mix(MID, WIN, Math.min(1, (r - 0.5) * 2.5)) : mix(MID, LOSS, Math.min(1, (0.5 - r) * 2.5)));

/**
 * teams: [{ l, m, h, won: true | false | null, recent: bool }] (one per team on the side shown)
 * opts: { size (tanks per team), title (aria label), onPick?(key), picked? }
 */
export function compField(teams, { size = 8, title = 'Team compositions', onPick, picked } = {}) {
  const W = 420, pad = 36, side = W - 2 * pad, hgt = (side * Math.sqrt(3)) / 2, H = Math.round(hgt + 2 * pad + 8);
  const BL = [pad, pad + hgt], BR = [pad + side, pad + hgt], TOP = [W / 2, pad];
  const at = (l, m, h) => [(l * BL[0] + m * BR[0] + h * TOP[0]) / size, (l * BL[1] + m * BR[1] + h * TOP[1]) / size];
  const wrap = el('div', 'cf');
  const stage = el('div', 'cf-stage');
  stage.style.aspectRatio = `${W} / ${H}`;

  // ---- the field: a Gaussian blur of the teams, drawn per pixel inside the triangle ----
  const scale = 2; // canvas pixels per viewBox unit (sharp enough on high-DPI screens, cheap to draw)
  const canvas = el('canvas', 'cf-canvas');
  canvas.width = W * scale; canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  const counts = new Map();
  for (const t of teams) {
    const k = `${t.l}-${t.m}-${t.h}`;
    const c = counts.get(k) ?? { l: t.l, m: t.m, h: t.h, n: 0, wins: 0, decided: 0, recent: 0 };
    c.n++;
    if (t.won != null) { c.decided++; if (t.won) c.wins++; }
    if (t.recent) c.recent++;
    counts.set(k, c);
  }
  const pts = [...counts.values()].map((c) => ({ ...c, xy: at(c.l, c.m, c.h) }));
  const cell = side / size; // distance between neighbouring mixes
  const sigma = cell * 0.75, inv = 1 / (2 * sigma * sigma), reach = (3 * sigma) ** 2;
  const img = ctx.createImageData(canvas.width, canvas.height);
  const density = new Float32Array(canvas.width * canvas.height);
  let peak = 0;
  const step = 2; // evaluate every other pixel and fill a 2x2 block
  const inside = (x, y) => { // barycentric test for the triangle
    const d = (BR[1] - TOP[1]) * (BL[0] - TOP[0]) + (TOP[0] - BR[0]) * (BL[1] - TOP[1]);
    const a = ((BR[1] - TOP[1]) * (x - TOP[0]) + (TOP[0] - BR[0]) * (y - TOP[1])) / d;
    const b = ((TOP[1] - BL[1]) * (x - TOP[0]) + (BL[0] - TOP[0]) * (y - TOP[1])) / d;
    return a >= -0.02 && b >= -0.02 && 1 - a - b >= -0.02;
  };
  const rates = new Float32Array(density.length).fill(NaN);
  for (let py = 0; py < canvas.height; py += step) {
    for (let px = 0; px < canvas.width; px += step) {
      const x = px / scale, y = py / scale;
      if (!inside(x, y)) continue;
      let d = 0, w = 0, dw = 0;
      for (const p of pts) {
        const dx = x - p.xy[0], dy = y - p.xy[1], r2 = dx * dx + dy * dy;
        if (r2 > reach) continue;
        const k = Math.exp(-r2 * inv);
        d += p.n * k;
        dw += p.decided * k;
        w += p.wins * k;
      }
      const i = py * canvas.width + px;
      density[i] = d;
      rates[i] = dw > 0.05 ? w / dw : NaN;
      if (d > peak) peak = d;
    }
  }
  for (let py = 0; py < canvas.height; py += step) {
    for (let px = 0; px < canvas.width; px += step) {
      const i = py * canvas.width + px;
      if (!density[i]) continue;
      const a = Math.pow(density[i] / peak, 0.55); // lift the quiet areas so rare mixes still show
      const [r, g, b] = rateRGB(Number.isNaN(rates[i]) ? null : rates[i]);
      for (let oy = 0; oy < step; oy++) for (let ox = 0; ox < step; ox++) {
        const j = ((py + oy) * canvas.width + px + ox) * 4;
        img.data[j] = r; img.data[j + 1] = g; img.data[j + 2] = b; img.data[j + 3] = Math.round(Math.min(1, a) * 235);
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  // ---- the frame, gridlines, edge ticks, the mixes themselves and the average markers ----
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg cf-svg', role: 'img', 'aria-label': title });
  s.append(svg('polygon', { points: [BL, BR, TOP].map((p) => p.join(',')).join(' '), class: 'tri-frame' }));
  for (let k = 2; k < size; k += 2) {
    for (const [a, b] of [[at(k, size - k, 0), at(k, 0, size - k)], [at(0, k, size - k), at(size - k, k, 0)], [at(size - k, 0, k), at(0, size - k, k)]]) {
      s.append(svg('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'tri-grid' }));
    }
  }
  const text = (x, y, str, cls, anchor = 'middle') => { const t = svg('text', { x, y, class: cls, 'text-anchor': anchor }); t.textContent = str; s.append(t); };
  text(BL[0] - 4, BL[1] + 22, `${size} light`, 'tri-corner is-light', 'start');
  text(BR[0] + 4, BR[1] + 22, `${size} medium`, 'tri-corner is-medium', 'end');
  text(TOP[0], TOP[1] - 12, `${size} heavy`, 'tri-corner is-heavy');
  // the balanced middle, for orientation
  const third = Math.round(size / 3);
  const mid = at(size - 2 * third, third, third);
  s.append(svg('circle', { cx: mid[0], cy: mid[1], r: 2.5, class: 'cf-center' }));

  for (const p of pts) {
    const r = Math.max(2, Math.min(7, 1.6 + Math.sqrt(p.n) * 1.2));
    const key = `${p.l}-${p.m}-${p.h}`;
    const dot = svg('circle', { cx: p.xy[0], cy: p.xy[1], r, class: `cf-dot${picked === key ? ' is-picked' : ''}`, tabindex: 0, role: 'button' });
    const rate = p.decided ? p.wins / p.decided : null;
    const lines = [[`${p.l} light · ${p.m} medium · ${p.h} heavy`], [String(p.n), `team${p.n > 1 ? 's' : ''}${p.recent ? `, ${p.recent} in the last 20 matches` : ''}`], [pct(rate), `won (${p.wins}–${p.decided - p.wins})`]];
    dot.setAttribute('aria-label', lines.map((l) => l.filter(Boolean).join(' ')).join(', '));
    hover(dot, lines);
    if (onPick) {
      dot.addEventListener('click', () => onPick(key));
      dot.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(key); } });
    }
    s.append(dot);
  }

  // average mix: all teams shown vs the latest 20 matches
  const avg = (list) => {
    if (!list.length) return null;
    const l = list.reduce((a, t) => a + t.l, 0) / list.length, m = list.reduce((a, t) => a + t.m, 0) / list.length, h = list.reduce((a, t) => a + t.h, 0) / list.length;
    return { l, m, h, xy: at(l, m, h) };
  };
  const all = avg(teams), recent = avg(teams.filter((t) => t.recent));
  const f1 = (v) => v.toFixed(1);
  if (all) {
    if (recent && Math.hypot(recent.xy[0] - all.xy[0], recent.xy[1] - all.xy[1]) > 4) {
      s.append(svg('line', { x1: all.xy[0], y1: all.xy[1], x2: recent.xy[0], y2: recent.xy[1], class: 'cf-drift', 'marker-end': 'url(#cf-arrow)' }));
      const defs = svg('defs');
      const marker = svg('marker', { id: 'cf-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' });
      marker.append(svg('path', { d: 'M0,0L10,5L0,10Z', class: 'cf-arrowhead' }));
      defs.append(marker);
      s.prepend(defs);
    }
    const ring = svg('circle', { cx: all.xy[0], cy: all.xy[1], r: 7, class: 'cf-avg', tabindex: 0 });
    hover(ring, [['Average mix'], [null, `${f1(all.l)} light · ${f1(all.m)} medium · ${f1(all.h)} heavy`]]);
    s.append(ring);
    if (recent) {
      const dot = svg('circle', { cx: recent.xy[0], cy: recent.xy[1], r: 5, class: 'cf-recent', tabindex: 0 });
      hover(dot, [['Latest 20 matches'], [null, `${f1(recent.l)} light · ${f1(recent.m)} medium · ${f1(recent.h)} heavy`]]);
      s.append(dot);
    }
  }
  stage.append(canvas, s);

  const key = el('div', 'cf-key');
  const ramp = el('span', 'cf-ramp');
  key.append(el('span', null, 'Won 0%'), ramp, el('span', null, '100%'), el('span', 'cf-key-sep', 'Brighter: more common'), el('span', 'cf-key-avg', '○ average · ● latest 20'));
  wrap.append(stage, key);
  return wrap;
}

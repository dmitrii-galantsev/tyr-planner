// Team comps on the light / medium / heavy triangle: one disc per mix that came up (how many light, medium and
// heavy tanks a team had). Area is how many teams ran it; colour is your win rate with it, on the same scale as
// the table (red below 50%, grey at 50%, blue above), pulled toward grey while the sample is small; a mix with
// fewer than MIN decided matches is a hollow ring with no colour at all. The commonest mixes carry their count.
// Under it, the average team as a bar of the three classes, for all the matches shown and for the latest 20.
import { el } from './dom.js';
import { hover, pct, rateColor } from './charts.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};
const MIN = 5;   // decided matches before a mix gets a colour (the table fades its rows below the same count)
const PRIOR = 2; // a win and a loss counted this many times each, so 5–0 doesn't shout as loud as 15–0
const CLASSES = [['l', 'light'], ['m', 'medium'], ['h', 'heavy']];
const f1 = (v) => v.toFixed(1);

/**
 * teams: [{ l, m, h, won: true | false | null, recent: bool }] (one per team on the side shown)
 * opts: { size (tanks per team), title (aria label), onPick?(key), picked? }
 */
export function compField(teams, { size = 8, title = 'Team compositions', onPick, picked } = {}) {
  const W = 420, padX = 30, padTop = 34, padBottom = 40, side = W - 2 * padX, hgt = (side * Math.sqrt(3)) / 2;
  const H = Math.round(padTop + hgt + padBottom);
  const BL = [padX, padTop + hgt], BR = [padX + side, padTop + hgt], TOP = [W / 2, padTop];
  const at = (l, m, h) => [(l * BL[0] + m * BR[0] + h * TOP[0]) / size, (l * BL[1] + m * BR[1] + h * TOP[1]) / size];
  const cell = side / size; // distance between neighbouring mixes

  const counts = new Map();
  for (const t of teams) {
    const k = `${t.l}-${t.m}-${t.h}`;
    const c = counts.get(k) ?? { key: k, l: t.l, m: t.m, h: t.h, n: 0, wins: 0, decided: 0, recent: 0 };
    c.n++;
    if (t.won != null) { c.decided++; if (t.won) c.wins++; }
    if (t.recent) c.recent++;
    counts.set(k, c);
  }
  const max = Math.max(1, ...[...counts.values()].map((c) => c.n));
  const maxR = cell * 0.45, minR = 4.5;
  const radius = (n) => Math.max(minR, maxR * Math.sqrt(n / max));

  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg cf-svg', role: 'group', 'aria-label': title });
  s.append(svg('polygon', { points: [BL, BR, TOP].map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' '), class: 'cf-frame' }));
  for (let k = 2; k < size; k += 2) {
    for (const [a, b] of [[at(k, size - k, 0), at(k, 0, size - k)], [at(0, k, size - k), at(size - k, k, 0)], [at(size - k, 0, k), at(0, size - k, k)]]) {
      s.append(svg('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'cf-grid' }));
    }
  }
  // corners: a block in the class colour (as in the table's glyphs) beside a label in a text colour
  const corner = (x, y, cls, str, anchor) => {
    const t = svg('text', { x, y, class: 'cf-corner', 'text-anchor': anchor });
    t.textContent = str;
    s.append(t);
    const w = str.length * 7.3, left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
    s.append(svg('rect', { x: left - 11, y: y - 10, width: 6, height: 11, rx: 1, class: `cf-swatch is-${cls}` }));
  };
  corner(BL[0] + 3, BL[1] + 28, 'light', `${size} light`, 'start');
  corner(BR[0] - 8, BR[1] + 28, 'medium', `${size} medium`, 'end');
  corner(TOP[0] + 6, TOP[1] - 16, 'heavy', `${size} heavy`, 'middle');

  // every possible mix: a speck where it never came up, a disc where it did (big ones first, so small ones stay on top)
  const marks = [];
  for (let h = 0; h <= size; h++) for (let m = 0; m <= size - h; m++) {
    const l = size - h - m;
    const [x, y] = at(l, m, h);
    const c = counts.get(`${l}-${m}-${h}`);
    if (!c) { s.append(svg('circle', { cx: x, cy: y, r: 1.4, class: 'cf-empty' })); continue; }
    marks.push({ ...c, x, y, r: radius(c.n) });
  }
  marks.sort((a, b) => b.n - a.n);
  for (const p of marks) {
    const rate = p.decided ? p.wins / p.decided : null;
    const sure = p.decided >= MIN;
    const shrunk = sure ? (p.wins + PRIOR) / (p.decided + 2 * PRIOR) : null;
    const g = svg('g', { class: `cf-mix${sure ? '' : ' is-thin'}${picked === p.key ? ' is-picked' : ''}`, tabindex: 0, role: 'button', 'aria-pressed': String(picked === p.key) });
    g.append(svg('circle', { cx: p.x, cy: p.y, r: Math.max(p.r + 3, cell * 0.36), class: 'cf-hit' }));
    if (picked === p.key) g.append(svg('circle', { cx: p.x, cy: p.y, r: p.r + 4, class: 'cf-pick' }));
    const disc = svg('circle', { cx: p.x, cy: p.y, r: sure ? p.r : p.r - 0.75, class: 'cf-disc' });
    if (sure) disc.style.fill = rateColor(shrunk);
    g.append(disc);
    if (sure && p.r >= 11) {
      // the fill is light at both ends of the scale and dark in the middle: pick the ink that reads on it
      const t = svg('text', { x: p.x, y: p.y + 4, class: `cf-n${Math.abs(shrunk - 0.5) < 0.12 ? ' on-dark' : ''}`, 'text-anchor': 'middle' });
      t.textContent = String(p.n);
      g.append(t);
    }
    const lines = [
      [`${p.l} light · ${p.m} medium · ${p.h} heavy`],
      [String(p.n), `team${p.n > 1 ? 's' : ''}${p.recent ? ` · ${p.recent} in the latest 20` : ''}`],
      [pct(rate), p.decided ? `won · ${p.wins}–${p.decided - p.wins}${sure ? '' : ' · few matches'}` : 'no result yet'],
    ];
    g.setAttribute('aria-label', lines.map((l) => l.filter(Boolean).join(' ')).join(', '));
    hover(g, lines);
    if (onPick) {
      g.addEventListener('click', () => onPick(p.key));
      g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(p.key); } });
    }
    s.append(g);
  }

  // ---- the average team: all the matches shown, and the latest 20 ----
  const avg = (list) => (list.length ? Object.fromEntries(CLASSES.map(([k]) => [k, list.reduce((a, t) => a + t[k], 0) / list.length])) : null);
  const lately = teams.filter((t) => t.recent);
  const all = avg(teams), recent = lately.length < teams.length ? avg(lately) : null;
  const mixes = el('div', 'cf-avg');
  const row = (label, a, base) => {
    const bar = el('div', 'cf-bar');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `${label}: average ${CLASSES.map(([k, name]) => `${f1(a[k])} ${name}`).join(', ')}`);
    for (const [k, name] of CLASSES) {
      const seg = el('span', `cf-seg is-${name}`);
      seg.style.flexGrow = String(Math.max(a[k], 0.01));
      const d = base ? Math.round((a[k] - base[k]) * 10) / 10 : 0;
      if (a[k] / size >= 0.12) seg.append(el('b', null, f1(a[k])));
      if (d && a[k] / size >= 0.22) seg.append(el('i', null, `${d > 0 ? '▲' : '▼'}${f1(Math.abs(d))}`));
      seg.tabIndex = 0;
      hover(seg, [[f1(a[k]), `${name} per team`], ...(base ? [[`${d > 0 ? '+' : d < 0 ? '−' : '±'}${f1(Math.abs(d))}`, 'against all matches']] : [])]);
      bar.append(seg);
    }
    mixes.append(el('span', 'cf-avg-label', label), bar);
  };
  if (all) row(`All ${teams.length}`, all);
  if (recent) row(`Latest ${lately.length}`, recent, all);

  // ---- a small key: the colour scale, the hollow ring, the sizes ----
  const key = el('div', 'cf-key');
  key.setAttribute('aria-hidden', 'true');
  const ramp = el('span', 'cf-ramp');
  for (const r of [0.1, 0.3, 0.5, 0.7, 0.9]) { const i = el('i'); i.style.background = rateColor(r); ramp.append(i); }
  const item = (...nodes) => { const box = el('span', 'cf-key-item'); box.append(...nodes); return box; };
  const disc = (cls, d) => { const i = el('i', `cf-key-disc ${cls}`); i.style.width = i.style.height = `${d}px`; return i; };
  key.append(
    item(el('span', null, 'Won 10%'), ramp, el('span', null, '90%')),
    item(disc('is-thin', 11), el('span', null, `<${MIN} matches`)),
    item(disc('', 7), el('span', null, '1'), disc('', 20), el('span', null, `${max} teams`)),
  );

  const wrap = el('div', 'cf');
  wrap.append(s, mixes, key);
  return wrap;
}

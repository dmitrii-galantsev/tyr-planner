// Team comps as a grid: lights across, heavies up, mediums the rest. Each mix that came up is a square sized by
// how many teams ran it and coloured by your win rate with it (the table's scale), pulled toward grey while the
// sample is small; under MIN decided matches it is an outline with no colour. Under it, the average team as a
// bar of the three classes, for all the matches shown and for the latest 20.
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
  // a grid: lights across, heavies up, mediums the rest (so the cells form a staircase)
  // rows stop one above the most heavies seen: the top of the staircase is mostly empty
  const topH = Math.min(size, Math.max(3, ...teams.map((t) => t.h + 1)));
  const W = 420, left = 40, bottom = 40, top = 6, right = 6;
  const cell = (W - left - right) / (size + 1), H = Math.round(top + cell * (topH + 1) + bottom);
  const X = (l) => left + l * cell, Y = (h) => top + (topH - h) * cell;

  const counts = new Map();
  for (const t of teams.filter((t) => t.h <= topH)) {
    const k = `${t.l}-${t.m}-${t.h}`;
    const c = counts.get(k) ?? { key: k, l: t.l, m: t.m, h: t.h, n: 0, wins: 0, decided: 0, recent: 0 };
    c.n++;
    if (t.won != null) { c.decided++; if (t.won) c.wins++; }
    if (t.recent) c.recent++;
    counts.set(k, c);
  }
  const max = Math.max(1, ...[...counts.values()].map((c) => c.n));
  const inner = (n) => (cell - 4) * Math.max(0.42, Math.sqrt(n / max)); // square side: area follows the count

  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg cf-svg', role: 'group', 'aria-label': title });
  // axes: light across, heavy up, each with its class swatch
  for (let i = 0; i <= size; i++) {
    const tx = svg('text', { x: X(i) + cell / 2, y: Y(0) + cell + 14, class: 'cf-tick', 'text-anchor': 'middle' }); tx.textContent = String(i); s.append(tx);
    if (i <= topH) { const ty = svg('text', { x: left - 8, y: Y(i) + cell / 2 + 4, class: 'cf-tick', 'text-anchor': 'end' }); ty.textContent = String(i); s.append(ty); }
  }
  const axis = (x, y, cls, str, rotate) => {
    const g = svg('g', rotate ? { transform: `rotate(-90 ${x} ${y})` } : {});
    g.append(svg('rect', { x: x - 2, y: y - 9, width: 6, height: 10, rx: 1, class: `cf-swatch is-${cls}` }));
    const t = svg('text', { x: x + 9, y, class: 'cf-axis' }); t.textContent = str; g.append(t);
    s.append(g);
  };
  axis(X(0) + 2, H - 4, 'light', 'light →');
  axis(12, Y(0) + cell - 2, 'heavy', 'heavy →', true);

  // every possible mix gets a cell; mixes that came up get a square sized by count, coloured by win rate
  const marks = [];
  for (let h = 0; h <= topH; h++) for (let l = 0; l <= size - h; l++) {
    const m = size - l - h;
    s.append(svg('rect', { x: X(l) + 1, y: Y(h) + 1, width: cell - 2, height: cell - 2, rx: 2, class: 'cf-cell' }));
    const c = counts.get(`${l}-${m}-${h}`);
    if (c) marks.push(c);
  }
  // the diagonal edge is "no mediums"; the corner at 0,0 is all mediums
  const mt = svg('text', { x: X(0) + 4, y: Y(0) + cell - 5, class: 'cf-hint' }); mt.textContent = `${size}M`; s.append(mt);
  for (const p of marks) {
    const rate = p.decided ? p.wins / p.decided : null;
    const sure = p.decided >= MIN;
    const shrunk = sure ? (p.wins + PRIOR) / (p.decided + 2 * PRIOR) : null;
    const cx = X(p.l) + cell / 2, cy = Y(p.h) + cell / 2, side = inner(p.n);
    const g = svg('g', { class: `cf-mix${sure ? '' : ' is-thin'}${picked === p.key ? ' is-picked' : ''}`, tabindex: 0, role: 'button', 'aria-pressed': String(picked === p.key) });
    g.append(svg('rect', { x: X(p.l), y: Y(p.h), width: cell, height: cell, class: 'cf-hit' }));
    if (picked === p.key) g.append(svg('rect', { x: X(p.l) + 1, y: Y(p.h) + 1, width: cell - 2, height: cell - 2, rx: 3, class: 'cf-pick' }));
    const sq = svg('rect', { x: cx - side / 2, y: cy - side / 2, width: side, height: side, rx: 2, class: 'cf-disc' });
    if (sure) sq.style.fill = rateColor(shrunk);
    g.append(sq);
    const t = svg('text', { x: cx, y: cy + 4, class: `cf-n${!sure || Math.abs(shrunk - 0.5) < 0.12 ? ' on-dark' : ''}`, 'text-anchor': 'middle' });
    t.textContent = String(p.n);
    g.append(t);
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
    item(el('span', null, 'number: teams · rest: medium')),
  );

  const wrap = el('div', 'cf');
  wrap.append(s, mixes, key);
  return wrap;
}

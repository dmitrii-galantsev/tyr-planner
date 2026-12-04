// Small charts for the replay analyzer, in plain SVG and HTML: thin marks (bars at most 24 px, 4 px rounded data
// ends, 2 px gaps), hairline axes, one shared tooltip on hover and keyboard focus, and the numbers always
// reachable without it (row figures, or a table under the chart). Colours come from the --chart-* variables in
// style.css, validated for colour vision deficiency on the dark surface.
import { el } from './dom.js';

// ---------- shared: SVG nodes, the tooltip, number formats, colours ----------
const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  // a chart is drawn at its own size and only ever shrinks to fit, so text stays the size it was set
  const box = tag === 'svg' && attrs.viewBox?.split(' ');
  if (box) { node.setAttribute('width', box[2]); node.setAttribute('height', box[3]); }
  return node;
};

// One tooltip for every chart: the value first, then what it is. Text only (names come from replays).
let tip = null;
function showTip(target, lines, event) {
  tip ??= document.body.appendChild(el('div', 'chart-tip'));
  tip.replaceChildren(...lines.map(([strong, rest], i) => {
    const row = el('div', i ? null : 'chart-tip-head');
    if (strong != null) row.append(el('b', null, strong));
    if (rest) row.append(document.createTextNode(strong != null ? ` ${rest}` : rest));
    return row;
  }));
  tip.hidden = false;
  const box = target.getBoundingClientRect();
  const x = event?.clientX ?? box.left + box.width / 2;
  const y = event?.clientY ?? box.top;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.min(innerWidth - w - 8, Math.max(8, x - w / 2))}px`;
  tip.style.top = `${y - h - 12 < 8 ? y + 18 : y - h - 12}px`;
}
const hideTip = () => { if (tip) tip.hidden = true; };

// Hover and focus show the same tooltip (lines: [[strong, rest], ...]); the mark lifts while it does (style.css).
export function hover(node, lines) {
  node.addEventListener('pointermove', (e) => showTip(node, lines, e));
  node.addEventListener('pointerleave', hideTip);
  node.addEventListener('focus', () => showTip(node, lines));
  node.addEventListener('blur', hideTip);
}

// A share as a whole percentage, and a tally's wins–losses.
export const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);
export const record = (t) => `${t.wins}–${t.losses}${t.likely ? ` (${t.likely} likely)` : ''}`;

// Win rates: red below 50%, grey at 50%, blue above (two hues and a neutral middle), stronger the further out.
export function rateColor(rate, { text = false } = {}) {
  if (rate == null) return text ? 'var(--dim)' : 'var(--chart-track)';
  const t = Math.min(1, Math.abs(rate - 0.5) * 2.5);
  const mid = text ? 'var(--fg2)' : 'var(--chart-none)';
  return `color-mix(in oklab, ${rate >= 0.5 ? 'var(--chart-win)' : 'var(--chart-loss)'} ${Math.round(t * 100)}%, ${mid})`;
}
/** A ratio around 1 (kills per death): same scale, on a log axis so 0.5 and 2 are equally far out. */
export const ratioColor = (x, opts) => rateColor(x == null ? null : 1 / (1 + Math.exp(-Math.log(Math.max(x, 0.01)) * 1.2)), opts);

// A column with a rounded data end (top) and a square baseline.
function column(x, y, w, h, r) {
  if (h <= 0) return '';
  r = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
const niceTick = (max) => [1, 2, 5, 10, 20, 50, 100].find((t) => max / t <= 5) ?? 200;
const scroller = (node) => { const s = el('div', 'chart-scroll'); s.append(node); return s; };

// Colour keys: items [[kind, label]], drawn with the .key-<kind> colours.
export function legend(items) {
  const box = el('div', 'chart-legend');
  for (const [kind, label] of items) {
    const item = el('span', 'chart-key');
    item.append(el('i', `key-${kind}`), document.createTextNode(label));
    box.append(item);
  }
  return box;
}

// A <details> with the chart's numbers as a table, for reading without hovering.
function tableView(head, rows) {
  const box = el('details', 'chart-table');
  box.append(el('summary', null, 'Table'));
  const table = el('table');
  const tr = el('tr');
  for (const h of head) tr.append(el('th', null, h));
  const thead = el('thead'); thead.append(tr);
  const tbody = el('tbody');
  for (const r of rows) {
    const row = el('tr');
    for (const c of r) row.append(el('td', typeof c === 'number' ? 'num' : null, String(c)));
    tbody.append(row);
  }
  table.append(thead, tbody);
  box.append(table);
  return box;
}

// ---------- when you play: matches per day, weekday by hour ----------
/**
 * Matches per day as stacked columns: wins, losses, then matches with no result (left before it was clear).
 * days: [{ label: 'YYYY-MM-DD', n, wins, losses }]
 */
export function dayColumns(days, { height = 150 } = {}) {
  const wrap = el('div', 'chart');
  if (!days.length) { wrap.append(el('p', 'chart-empty', 'No matches in this period.')); return wrap; }
  // fill the gaps so the axis is time, not just the days played
  const start = new Date(`${days[0].label}T00:00`), end = new Date(`${days.at(-1).label}T00:00`);
  const byLabel = new Map(days.map((d) => [d.label, d]));
  const all = [];
  for (let d = new Date(start); d <= end && all.length < 400; d.setDate(d.getDate() + 1)) {
    const label = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    all.push(byLabel.get(label) ?? { label, n: 0, wins: 0, losses: 0 });
  }
  const max = Math.max(1, ...all.map((d) => d.n));
  const tick = niceTick(max);
  const top = Math.ceil(max / tick) * tick;
  const left = 28, bottom = 22, w = Math.max(320, all.length * 30 + left), plot = height - bottom - 6;
  const slot = (w - left) / all.length, bar = Math.min(24, slot - 4);
  const s = svg('svg', { viewBox: `0 0 ${w} ${height}`, class: 'chart-svg', role: 'img', 'aria-label': `Matches per day, ${days.length} days played` });
  for (let v = 0; v <= top; v += tick) {
    const y = 6 + plot - (v / top) * plot;
    s.append(svg('line', { x1: left, x2: w, y1: y, y2: y, class: v ? 'grid' : 'axis' }));
    const t = svg('text', { x: left - 6, y: y + 3, class: 'tick', 'text-anchor': 'end' }); t.textContent = v; s.append(t);
  }
  const fmt = (label) => new Date(`${label}T00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const every = Math.ceil(all.length / Math.max(1, Math.floor((w - left) / 64)));
  all.forEach((d, i) => {
    const x = left + i * slot + (slot - bar) / 2;
    const g = svg('g', { class: 'col', tabindex: d.n ? 0 : -1 });
    let y = 6 + plot;
    const parts = [['win', d.wins], ['loss', d.losses], ['none', d.n - d.wins - d.losses]].filter(([, v]) => v > 0);
    parts.forEach(([kind, v], k) => {
      const h = (v / top) * plot;
      const isTop = k === parts.length - 1;
      const gap = k ? 2 : 0; // surface gap between stacked parts
      g.append(svg('path', { d: column(x, y - h + gap, bar, h - gap, isTop ? 4 : 0), class: `fill-${kind}` }));
      y -= h;
    });
    g.append(svg('rect', { x: left + i * slot, y: 6, width: slot, height: plot, class: 'hit' }));
    if (d.n) hover(g, [[String(d.n), `match${d.n > 1 ? 'es' : ''} · ${fmt(d.label)}`], [null, `${d.wins} won · ${d.losses} lost${d.n - d.wins - d.losses ? ` · ${d.n - d.wins - d.losses} unknown` : ''}`]]);
    s.append(g);
    if (i % every === 0) {
      const t = svg('text', { x: left + i * slot + slot / 2, y: height - 6, class: 'tick', 'text-anchor': 'middle' });
      t.textContent = fmt(d.label); s.append(t);
    }
  });
  wrap.append(legend([['win', 'Won'], ['loss', 'Lost'], ['none', 'No result']]), scroller(s));
  wrap.append(tableView(['Day', 'Matches', 'Won', 'Lost'], days.map((d) => [d.label, d.n, d.wins, d.losses])));
  return wrap;
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** When you play: weekday by hour, one blue ramp (darker is fewer). */
export function weekHeatmap(grid) {
  const wrap = el('div', 'chart');
  const max = Math.max(1, ...grid.flat());
  const cell = 16, gap = 2, left = 32, top = 16;
  const w = left + 24 * (cell + gap), h = top + 7 * (cell + gap);
  const s = svg('svg', { viewBox: `0 0 ${w} ${h}`, class: 'chart-svg heat', role: 'img', 'aria-label': 'Matches by weekday and hour' });
  for (let hr = 0; hr < 24; hr += 6) {
    const t = svg('text', { x: left + hr * (cell + gap), y: 10, class: 'tick' }); t.textContent = `${String(hr).padStart(2, '0')}:00`; s.append(t);
  }
  grid.forEach((row, d) => {
    const t = svg('text', { x: 0, y: top + d * (cell + gap) + 12, class: 'tick' }); t.textContent = DAYS[d]; s.append(t);
    row.forEach((n, hr) => {
      const step = n ? 1 + Math.min(4, Math.floor((n / max) * 5)) : 0;
      const r = svg('rect', { x: left + hr * (cell + gap), y: top + d * (cell + gap), width: cell, height: cell, rx: 2, class: `heat-${step}`, tabindex: n ? 0 : -1 });
      if (n) hover(r, [[String(n), `match${n > 1 ? 'es' : ''}`], [null, `${DAYS[d]} ${String(hr).padStart(2, '0')}:00–${String(hr).padStart(2, '0')}:59`]]);
      s.append(r);
    });
  });
  const scale = el('div', 'heat-scale');
  scale.append(el('span', null, 'Fewer'));
  for (let i = 1; i <= 5; i++) scale.append(el('i', `heat-${i}`));
  scale.append(el('span', null, `More (${max} at most)`));
  wrap.append(scroller(s), scale);
  wrap.append(tableView(['Day', ...Array.from({ length: 24 }, (_, i) => String(i))], grid.map((row, d) => [DAYS[d], ...row])));
  return wrap;
}

// ---------- one match: team health over time ----------
/**
 * Health over time as eased steps: flat between changes (the value held), then a short S-curve into each new
 * value over `ease` px (about a second), so drops land when they happened but don't look like square teeth.
 */
function easedSteps(pts, ease) {
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    if (y1 === y0) { d += `L${x1.toFixed(1)},${y1.toFixed(1)}`; continue; }
    const e = Math.min(ease, (x1 - x0) * 0.6);
    const xs = x1 - e;
    if (xs > x0) d += `L${xs.toFixed(1)},${y0.toFixed(1)}`;
    d += `C${(xs + e / 2).toFixed(1)},${y0.toFixed(1)} ${(x1 - e / 2).toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}

/**
 * Team health over a match: your team and the enemy's, each as a share of its pool (pools differ), with a
 * crosshair readout and a mark where you died.
 * teams: [{ team, maxHealth, healthOverTime: [[t, hp], ...] }], mine: your team id, diedAt: seconds or null
 */
export function healthChart(teams, mine, { diedAt = null, seconds = 0 } = {}) {
  const wrap = el('div', 'chart');
  const w = 720, h = 190, left = 34, right = 76, top = 8, bottom = 20;
  const end = Math.max(seconds, ...teams.flatMap((t) => t.healthOverTime.map(([x]) => x)), 1);
  const X = (t) => left + (t / end) * (w - left - right);
  const Y = (share) => top + (1 - share) * (h - top - bottom);
  const s = svg('svg', { viewBox: `0 0 ${w} ${h}`, class: 'chart-svg', role: 'img', 'aria-label': 'Team health over the match' });
  for (const v of [0, 0.5, 1]) {
    s.append(svg('line', { x1: left, x2: w - right, y1: Y(v), y2: Y(v), class: v ? 'grid' : 'axis' }));
    const t = svg('text', { x: left - 6, y: Y(v) + 3, class: 'tick', 'text-anchor': 'end' }); t.textContent = pct(v); s.append(t);
  }
  const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
  for (let t = 0; t <= end; t += 60) {
    const tx = svg('text', { x: X(t), y: h - 4, class: 'tick', 'text-anchor': 'middle' }); tx.textContent = mmss(t); s.append(tx);
  }
  const ordered = [...teams].sort((a, b) => (a.team === mine ? -1 : b.team === mine ? 1 : 0));
  const share = (team, t) => {
    let v = team.maxHealth;
    for (const [x, hp] of team.healthOverTime) { if (x > t) break; v = hp; }
    return v / Math.max(1, team.maxHealth);
  };
  for (const team of ordered) {
    const kind = team.team === mine ? 'win' : 'loss';
    const pts = [[0, team.maxHealth], ...team.healthOverTime, [end, team.healthOverTime.at(-1)?.[1] ?? team.maxHealth]];
    // one point per moment (the last value there), joined by eased steps
    const byX = new Map();
    for (const [t, hp] of pts) byX.set(Math.round(X(t) * 2) / 2, Y(hp / Math.max(1, team.maxHealth)));
    const xy = [...byX].sort((p, q) => p[0] - q[0]);
    const d = easedSteps(xy, Math.max(2, X(1.2) - X(0)));
    s.append(svg('path', { d: `${d}L${xy.at(-1)[0].toFixed(1)},${Y(0)}L${xy[0][0].toFixed(1)},${Y(0)}Z`, class: `area-${kind}` }));
    s.append(svg('path', { d, class: `line-${kind}` }));
    const last = share(team, end);
    s.append(svg('circle', { cx: X(end), cy: Y(last), r: 4, class: `dot-${kind}` }));
    const label = svg('text', { x: X(end) + 8, y: Y(last) + 4, class: 'end-label' });
    label.textContent = `${team.team === mine ? 'Yours' : 'Enemy'} ${pct(last)}`;
    s.append(label);
  }
  if (diedAt != null) {
    s.append(svg('line', { x1: X(diedAt), x2: X(diedAt), y1: top, y2: h - bottom, class: 'marker' }));
    const t = svg('text', { x: X(diedAt) + 4, y: top + 10, class: 'tick' }); t.textContent = 'You died'; s.append(t);
  }
  const cross = svg('line', { y1: top, y2: h - bottom, class: 'crosshair', visibility: 'hidden' });
  const hit = svg('rect', { x: left, y: top, width: w - left - right, height: h - top - bottom, class: 'hit', tabindex: 0 });
  const readout = (t) => [[mmss(t), 'into the match'], ...ordered.map((team) => [pct(share(team, t)), team.team === mine ? 'your team' : 'enemy team'])];
  hit.addEventListener('pointermove', (e) => {
    const box = hit.getBoundingClientRect();
    const t = Math.max(0, Math.min(end, ((e.clientX - box.left) / box.width) * end));
    cross.setAttribute('x1', X(t)); cross.setAttribute('x2', X(t)); cross.setAttribute('visibility', 'visible');
    showTip(hit, readout(t), e);
  });
  hit.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
  hit.addEventListener('focus', () => showTip(hit, readout(end)));
  hit.addEventListener('blur', hideTip);
  s.append(cross, hit);
  wrap.append(legend([['win', 'Your team'], ['loss', 'Enemy team']]), scroller(s));
  return wrap;
}

// ---------- the overview: a win-rate ring and recent form ----------
export function ring(rate, { size = 148, stroke = 12, sub = '', color } = {}) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const s = svg('svg', { viewBox: `0 0 ${size} ${size}`, class: 'chart-svg ring', role: 'img', 'aria-label': `Win rate ${pct(rate)}` });
  s.append(svg('circle', { cx: size / 2, cy: size / 2, r, class: 'ring-track', 'stroke-width': stroke }));
  if (rate != null) {
    s.append(svg('circle', {
      cx: size / 2, cy: size / 2, r, class: 'ring-fill', 'stroke-width': stroke, ...(color ? { style: `stroke: ${color}` } : {}),
      'stroke-dasharray': `${Math.max(0.001, rate * c)} ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})`,
    }));
  }
  // the 50% mark
  s.append(svg('line', { x1: size / 2, y1: size - stroke - 4, x2: size / 2, y2: size + 2, class: 'ring-mid' }));
  const t = svg('text', { x: size / 2, y: size / 2 + 4, class: 'ring-value' }); t.textContent = pct(rate);
  const u = svg('text', { x: size / 2, y: size / 2 + 26, class: 'ring-sub' }); u.textContent = sub;
  s.append(t, u);
  return s;
}

/**
 * Recent form: one pip per match, oldest left, the newest at the right edge.
 * items: [{ result: 'win' | 'loss' | 'ahead' | 'behind' | null, tip: [[strong, rest], ...], onClick? }]
 */
export function formStrip(items) {
  const box = el('ol', 'form-strip');
  box.setAttribute('aria-label', 'Recent results, oldest first');
  for (const it of items) {
    const li = el('li', `form-pip is-${it.result ?? 'none'}`);
    li.tabIndex = 0;
    li.setAttribute('aria-label', it.tip.map(([a, b]) => [a, b].filter(Boolean).join(' ')).join(', '));
    hover(li, it.tip);
    if (it.onClick) { li.classList.add('is-link'); li.addEventListener('click', it.onClick); li.addEventListener('keydown', (e) => { if (e.key === 'Enter') it.onClick(); }); }
    box.append(li);
  }
  return box;
}

// ---------- tables: sortable, with count, win-rate and picture cells ----------
/**
 * A table sortable by any column: click (or Enter on) a header; again to flip. Rows stay plain data.
 * columns: [{ key, label, num?, value?(row) (what it sorts by), cell?(row) -> Node | string, cls? }]
 * opts: { sort: {key, dir}, onSort?(sort), limit? (rows before "Show all"), onRow?(row), detail?(row) -> Node | null }
 */
export function sortTable(columns, rows, { sort, onSort, limit = 0, onRow, detail, rowClass, empty = 'Nothing here yet.', label } = {}) {
  const wrap = el('div', 'st-wrap');
  const scroll = el('div', 'st-scroll');
  const table = el('table', 'st');
  if (label) table.setAttribute('aria-label', label);
  const tbody = el('tbody');
  const head = el('tr');
  let { key, dir } = sort ?? { key: columns[0].key, dir: columns[0].num ? 'desc' : 'asc' };
  let all = false;
  const ths = columns.map((c) => {
    const th = el('th', [c.num ? 'num' : c.cls, c.wide && 'is-wide'].filter(Boolean).join(' ') || null);
    th.scope = 'col';
    if (c.sortable === false) { th.append(c.label); return th; }
    const b = el('button', 'st-sort');
    b.type = 'button';
    b.append(el('span', null, c.label), el('i', 'st-arrow'));
    b.addEventListener('click', () => {
      if (key === c.key) dir = dir === 'asc' ? 'desc' : 'asc';
      else { key = c.key; dir = c.num ? 'desc' : 'asc'; }
      onSort?.({ key, dir });
      draw();
    });
    th.append(b);
    return th;
  });
  head.append(...ths);
  const thead = el('thead');
  thead.append(head);
  table.append(thead, tbody);
  scroll.append(table);
  const more = el('button', 'st-more');
  more.type = 'button';
  more.addEventListener('click', () => { all = !all; draw(); });
  wrap.append(scroll, more);
  const valueOf = (c, r) => (c.value ? c.value(r) : r[c.key]);
  // bar: true columns show their number with a bar scaled to the column's largest
  const maxOf = new Map(columns.filter((c) => c.bar).map((c) => [c.key, Math.max(0, ...rows.map((r) => Number(valueOf(c, r)) || 0))]));

  function draw() {
    columns.forEach((c, i) => ths[i].setAttribute('aria-sort', c.key === key ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'));
    const col = columns.find((c) => c.key === key) ?? columns[0];
    const sorted = [...rows].sort((a, b) => {
      const x = valueOf(col, a), y = valueOf(col, b);
      if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1; // blanks last
      const d = typeof x === 'string' ? x.localeCompare(y) : x - y;
      return dir === 'asc' ? d : -d;
    });
    const shown = limit && !all ? sorted.slice(0, limit) : sorted;
    const out = [];
    for (const r of shown) {
      const tr = el('tr', rowClass?.(r) ?? null);
      for (const c of columns) {
        const td = el('td', [c.num ? 'num' : c.cls, c.wide && 'is-wide'].filter(Boolean).join(' ') || null);
        const v = c.cell ? c.cell(r) : c.bar ? countCell(valueOf(c, r), maxOf.get(c.key)) : valueOf(c, r);
        td.append(v instanceof Node ? v : document.createTextNode(v == null || v === '' ? '–' : String(v)));
        tr.append(td);
      }
      if (onRow) {
        tr.classList.add('is-link');
        tr.tabIndex = 0;
        const go = () => { onRow(r); draw(); };
        tr.addEventListener('click', (e) => { if (!e.target.closest('button, a')) go(); });
        tr.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === tr) { e.preventDefault(); go(); } });
      }
      out.push(tr);
      const extra = detail?.(r);
      if (extra) {
        tr.setAttribute('aria-expanded', 'true');
        const dtr = el('tr', 'st-detail');
        const td = el('td');
        td.colSpan = columns.length;
        td.append(extra);
        dtr.append(td);
        out.push(dtr);
      } else if (detail) tr.setAttribute('aria-expanded', 'false');
    }
    if (!rows.length) { const tr = el('tr'); const td = el('td', 'st-empty', empty); td.colSpan = columns.length; tr.append(td); out.push(tr); }
    tbody.replaceChildren(...out);
    more.hidden = !limit || rows.length <= limit;
    more.textContent = all ? 'Show fewer' : `Show all ${rows.length}`;
  }
  draw();
  return wrap;
}

/** A count with a bar scaled to the column's largest. */
function countCell(n, max) {
  const box = el('span', 'st-count');
  const bar = el('i');
  bar.style.width = `${max ? Math.max(2, (n / max) * 100) : 0}%`;
  box.append(el('b', null, String(n ?? '–')), bar);
  return box;
}

/** A win rate in a table cell: the figure, and a short bar with a tick at your overall win rate (`ref`). */
export function rateCell(rate, tip, ref = 0.5) {
  const box = el('span', 'st-rate');
  const bar = el('span', 'st-rate-bar');
  bar.style.setProperty('--ref', `${Math.round((ref ?? 0.5) * 1000) / 10}%`);
  const fill = el('span', 'st-rate-fill');
  fill.style.width = `${Math.round((rate ?? 0) * 100)}%`;
  fill.style.background = rateColor(rate);
  if (rate == null) bar.classList.add('is-empty');
  bar.append(fill);
  const b = el('b', null, pct(rate));
  b.style.color = rateColor(rate, { text: true });
  box.append(b, bar);
  if (tip) { box.tabIndex = -1; hover(box, tip); }
  return box;
}

/** A tank or map with its picture. */
export function thumbName(src, name, { kind = 'tank', sub } = {}) {
  const box = el('span', `thumb-name is-${kind}`);
  const frame = el('span', 'thumb');
  if (src) {
    const img = el('img');
    img.src = src; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
    img.addEventListener('error', () => img.remove());
    frame.append(img);
  }
  const text = el('span', 'thumb-text');
  text.append(el('span', 'thumb-label', name));
  if (sub) text.append(el('small', null, sub));
  box.append(frame, text);
  return box;
}

// ---------- map rotation: when each map came up, across your matches ----------
/**
 * rows: [{ label, image, n, recentShare, share, rate, ticks: Set(match indexes), onClick }]
 * order: the matches oldest first, as { result, resultLabel, when } — the shared time axis.
 */
export function rotation(rows, order, { days = [], recent = 20 } = {}) {
  const box = el('div', 'rot');
  const N = Math.max(1, order.length);
  const axis = el('div', 'rot-axis');
  axis.append(el('span', 'rot-axis-name', 'Map'));
  const scale = el('div', 'rot-scale');
  // labels too close together: keep the one for the bigger day
  const size = (i) => (days[i + 1]?.start ?? N) - days[i].start;
  const shown = [];
  days.forEach((d, i) => {
    const prev = shown.at(-1);
    if (prev != null && (d.start - days[prev].start) / N < 0.07) { if (size(i) > size(prev)) shown[shown.length - 1] = i; }
    else shown.push(i);
  });
  for (const [i, d] of days.entries()) {
    const mark = el('span', 'rot-day', shown.includes(i) ? d.label : '');
    mark.style.left = `${(d.start / N) * 100}%`;
    scale.append(mark);
  }
  const lately = el('span', 'rot-recent-band');
  lately.style.left = `${Math.max(0, (N - recent) / N) * 100}%`;
  scale.append(lately);
  axis.append(scale, el('span', 'rot-axis-figs', `Last ${Math.min(recent, N)} · all`));
  box.append(axis);
  for (const r of rows) {
    const row = el('div', 'rot-row');
    const name = el('button', 'rot-name');
    name.type = 'button';
    name.append(thumbName(r.image, r.label, { kind: 'map', sub: `${r.n} match${r.n === 1 ? '' : 'es'} · ${pct(r.rate)} won` }));
    name.addEventListener('click', r.onClick);
    const strip = el('div', 'rot-strip');
    for (const d of days) if (d.start) { const sep = el('i', 'rot-sep'); sep.style.left = `${(d.start / N) * 100}%`; strip.append(sep); }
    const band = el('i', 'rot-band'); band.style.left = `${Math.max(0, (N - recent) / N) * 100}%`; strip.append(band);
    const w = Math.max(0.35, Math.min(1.6, 100 / N * 0.7));
    for (const i of r.ticks) {
      const t = el('i', `rot-tick is-${order[i].result ?? 'none'}`);
      t.style.left = `${((i + 0.5) / N) * 100}%`;
      t.style.width = `max(2px, ${w}%)`;
      strip.append(t);
    }
    strip.addEventListener('pointermove', (e) => {
      const b = strip.getBoundingClientRect();
      const i = Math.min(N - 1, Math.max(0, Math.floor(((e.clientX - b.left) / b.width) * N)));
      // the nearest match on this map within a few slots
      let best = null;
      for (const j of r.ticks) if (best == null || Math.abs(j - i) < Math.abs(best - i)) best = j;
      if (best == null || Math.abs(best - i) > Math.max(2, N / 60)) { hideTip(); return; }
      const o = order[best];
      showTip(strip, [[o.resultLabel, `on ${r.label}`], [null, o.when]], e);
    });
    strip.addEventListener('pointerleave', hideTip);
    const delta = r.recentShare - r.share;
    const figs = el('div', 'rot-figs');
    const trend = el('span', `rot-trend ${Math.abs(delta) < 0.04 ? 'is-flat' : delta > 0 ? 'is-up' : 'is-down'}`, Math.abs(delta) < 0.04 ? '·' : delta > 0 ? '▲' : '▼');
    trend.setAttribute('aria-label', Math.abs(delta) < 0.04 ? 'about as often lately' : delta > 0 ? 'more often lately' : 'less often lately');
    figs.append(el('b', null, pct(r.recentShare)), trend, el('span', null, pct(r.share)));
    figs.title = `${pct(r.recentShare)} of your last ${Math.min(recent, N)} matches, ${pct(r.share)} of all`;
    row.append(name, strip, figs);
    box.append(row);
  }
  return box;
}

// ---------- team comps: every light / medium / heavy mix of a team, on a triangle ----------
const RECENCY = ['#24364d', '#2b5679', '#3277a6', '#45a0d6', '#8fd3ff']; // one hue, older is darker
const recencyColor = (f) => RECENCY[Math.max(0, Math.min(4, Math.floor(f * 5 - 1e-9)))];

/**
 * comps: Map 'l-m-h' -> { l, m, h, n, last (0..1, 1 = the newest match), label, tip }. size: players per team.
 */
export function compTriangle(comps, size, { onPick, picked } = {}) {
  const W = 420, pad = 34, side = W - 2 * pad, hgt = side * Math.sqrt(3) / 2, H = hgt + 2 * pad + 6;
  const BL = [pad, pad + hgt], BR = [pad + side, pad + hgt], TOP = [W / 2, pad];
  const at = (l, m, h) => [(l * BL[0] + m * BR[0] + h * TOP[0]) / size, (l * BL[1] + m * BR[1] + h * TOP[1]) / size];
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg tri', role: 'img', 'aria-label': 'Team compositions by light, medium and heavy tanks' });
  s.append(svg('polygon', { points: [BL, BR, TOP].map((p) => p.join(',')).join(' '), class: 'tri-frame' }));
  // gridlines every 2 tanks
  for (let k = 2; k < size; k += 2) {
    for (const [a, b] of [[at(k, size - k, 0), at(k, 0, size - k)], [at(0, k, size - k), at(size - k, k, 0)], [at(size - k, 0, k), at(0, size - k, k)]]) {
      s.append(svg('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'tri-grid' }));
    }
  }
  const corner = (p, text, cls, dx, dy) => { const t = svg('text', { x: p[0] + dx, y: p[1] + dy, class: `tri-corner ${cls}` }); t.textContent = text; s.append(t); };
  corner(BL, `${size} light`, 'is-light', 0, 22);
  corner(BR, `${size} medium`, 'is-medium', 0, 22);
  corner(TOP, `${size} heavy`, 'is-heavy', 0, -12);
  const max = Math.max(1, ...[...comps.values()].map((c) => c.n));
  const maxR = (side / size) * 0.48;
  for (let h = 0; h <= size; h++) for (let m = 0; m <= size - h; m++) {
    const l = size - h - m;
    const [x, y] = at(l, m, h);
    const c = comps.get(`${l}-${m}-${h}`);
    if (!c) { s.append(svg('circle', { cx: x, cy: y, r: 1.6, class: 'tri-empty' })); continue; }
    const r = Math.max(3.5, maxR * Math.sqrt(c.n / max));
    const dot = svg('circle', { cx: x, cy: y, r, fill: recencyColor(c.last), class: `tri-dot${picked === c.key ? ' is-picked' : ''}`, tabindex: 0, role: 'button', 'aria-label': c.tip.map((t) => t.filter(Boolean).join(' ')).join(', ') });
    hover(dot, c.tip);
    if (onPick) {
      dot.addEventListener('click', () => onPick(c.key));
      dot.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(c.key); } });
    }
    s.append(dot);
  }
  const wrap = el('div', 'tri-wrap');
  wrap.append(s);
  const key = el('div', 'tri-key');
  const ramp = el('span', 'tri-ramp');
  for (const c of RECENCY) { const i = el('i'); i.style.background = c; ramp.append(i); }
  key.append(el('span', null, 'Seen long ago'), ramp, el('span', null, 'lately'), el('span', 'tri-size', 'Bigger: more teams'));
  wrap.append(key);
  return wrap;
}

/** A team mix as a row of squares, light then medium then heavy. */
export function compGlyph(l, m, h) {
  const box = el('span', 'comp-glyph');
  box.setAttribute('aria-label', `${l} light, ${m} medium, ${h} heavy`);
  for (const [n, cls] of [[l, 'light'], [m, 'medium'], [h, 'heavy']]) for (let i = 0; i < n; i++) box.append(el('i', `is-${cls}`));
  box.append(el('span', 'comp-text', `${l}·${m}·${h}`));
  return box;
}

// ---------- picking a range of matches: a timeline of play sessions with a brush ----------
/**
 * One bar per match (oldest left), grouped into play sessions; the gaps between sessions are squeezed so a
 * week off doesn't take the width. Drag to pick a range; drag its edges or its middle; double-click a session
 * to pick just it; Esc, or double-click outside, picks everything. Edges snap to sessions (hold Alt: exact).
 * items: [{ result }] oldest first; groups: [{ from, to (item indexes, inclusive), label }]
 * sel: [i0, i1] or null (everything); onChange(sel | null, final)
 */
export function rangeTimeline(items, groups, sel, onChange) {
  const N = items.length;
  const GAP = Math.max(1.5, N / 60);
  const groupOf = new Int32Array(N);
  groups.forEach((g, gi) => { for (let i = g.from; i <= g.to; i++) groupOf[i] = gi; });
  const U = N + GAP * Math.max(0, groups.length - 1);
  const pos = (i) => ((i + GAP * groupOf[i]) / U) * 100; // left edge of item i, in %
  const slot = 100 / U;
  const box = el('div', 'rt');
  const track = el('div', 'rt-track');
  for (const g of groups) {
    const band = el('div', 'rt-group');
    band.style.left = `${pos(g.from)}%`;
    band.style.width = `${pos(g.to) + slot - pos(g.from)}%`;
    band.title = `${g.label}: ${g.to - g.from + 1} match${g.to > g.from ? 'es' : ''} (double-click to pick)`;
    band.dataset.group = String(groups.indexOf(g));
    const label = el('span', 'rt-label', g.label);
    band.append(label);
    track.append(band);
  }
  const bars = el('div', 'rt-bars');
  items.forEach((it, i) => {
    const b = el('i', `rt-bar is-${it.result ?? 'none'}`);
    b.style.left = `${pos(i)}%`;
    b.style.width = `${slot}%`;
    bars.append(b);
  });
  const shadeL = el('div', 'rt-shade'), shadeR = el('div', 'rt-shade');
  const selBox = el('div', 'rt-sel');
  const handle = (side) => {
    const h = el('div', `rt-handle is-${side}`);
    h.tabIndex = 0;
    h.setAttribute('role', 'slider');
    h.setAttribute('aria-label', side === 'l' ? 'Range start' : 'Range end');
    h.setAttribute('aria-valuemin', '1');
    h.setAttribute('aria-valuemax', String(N));
    return h;
  };
  const hl = handle('l'), hr = handle('r');
  selBox.append(hl, hr);
  track.append(bars, shadeL, shadeR, selBox);
  box.append(track);

  let cur = sel ? [...sel] : null;
  const paint = () => {
    const [a, b] = cur ?? [0, N - 1];
    const left = pos(a), right = pos(b) + slot;
    selBox.style.left = `${left}%`;
    selBox.style.width = `${right - left}%`;
    shadeL.style.left = '0'; shadeL.style.width = `${left}%`;
    shadeR.style.left = `${right}%`; shadeR.style.width = `${100 - right}%`;
    box.classList.toggle('is-all', !cur);
    hl.setAttribute('aria-valuenow', String(a + 1)); hl.setAttribute('aria-valuetext', `match ${a + 1} of ${N}`);
    hr.setAttribute('aria-valuenow', String(b + 1)); hr.setAttribute('aria-valuetext', `match ${b + 1} of ${N}`);
  };
  paint();
  let frame = 0;
  const emit = (final) => {
    const out = cur && (cur[0] > 0 || cur[1] < N - 1) ? [...cur] : null;
    cancelAnimationFrame(frame);
    if (final) onChange(out, true);
    else frame = requestAnimationFrame(() => onChange(out, false));
  };
  const indexAt = (clientX) => {
    const r = track.getBoundingClientRect();
    const u = ((clientX - r.left) / r.width) * U;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < N; i++) { const d = Math.abs(i + GAP * groupOf[i] + 0.5 - u); if (d < bestD) { bestD = d; best = i; } }
    return best;
  };
  const snap = ([a, b]) => [groups[groupOf[a]].from, groups[groupOf[b]].to];

  let drag = null;
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const i = indexAt(e.clientX);
    const [a, b] = cur ?? [0, N - 1];
    const mode = e.target === hl ? 'l' : e.target === hr ? 'r' : cur && (e.target === selBox) ? 'move' : 'new';
    drag = { mode, start: i, x: e.clientX, a, b, moved: false };
    track.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  track.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
    drag.moved = true;
    const i = indexAt(e.clientX);
    if (drag.mode === 'l') cur = [Math.min(i, drag.b), drag.b];
    else if (drag.mode === 'r') cur = [drag.a, Math.max(i, drag.a)];
    else if (drag.mode === 'move') {
      const d = Math.max(-drag.a, Math.min(N - 1 - drag.b, i - drag.start));
      cur = [drag.a + d, drag.b + d];
    } else cur = [Math.min(drag.start, i), Math.max(drag.start, i)];
    paint();
    emit(false);
  });
  const end = (e) => {
    if (!drag) return;
    const { moved, mode } = drag;
    drag = null;
    if (!moved) return;
    if (!e.altKey && mode !== 'move' && cur) cur = snap(cur);
    paint();
    emit(true);
  };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  track.addEventListener('dblclick', (e) => {
    const g = e.target.closest('.rt-group');
    const gi = g ? Number(g.dataset.group) : groupOf[indexAt(e.clientX)];
    const grp = groups[gi];
    const x = indexAt(e.clientX);
    if (!grp || (!g && (x < grp.from || x > grp.to))) cur = null;
    else cur = [grp.from, grp.to];
    paint();
    emit(true);
  });
  const key = (side) => (e) => {
    const [a, b] = cur ?? [0, N - 1];
    let v = side === 'l' ? a : b;
    if (e.key === 'Escape') { cur = null; paint(); emit(true); return; }
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    if (e.key === 'Home') v = side === 'l' ? 0 : a;
    else if (e.key === 'End') v = side === 'r' ? N - 1 : b;
    else if (e.shiftKey) { // a whole session
      const gi = groupOf[v] + step;
      if (groups[gi]) v = side === 'l' ? groups[gi].from : groups[gi].to;
    } else v += step;
    v = Math.max(0, Math.min(N - 1, v));
    cur = side === 'l' ? [Math.min(v, b), b] : [a, Math.max(v, a)];
    paint();
    emit(true);
  };
  hl.addEventListener('keydown', key('l'));
  hr.addEventListener('keydown', key('r'));
  return box;
}

// Recent maps as a mosaic of their art: each map's tile is sized by how often it came up in your latest
// matches (a squarified treemap), with its share, the change from your usual share, your win rate there and
// how long ago you last played it.
import { el } from './dom.js';
import { hover, pct, rateColor } from './charts.js';
import { squarify } from './treemap.js';

/**
 * maps: [{ name, image, n (matches in the range shown), lately (share of the latest 20, optional), wins, decided,
 *          ago (matches since last played, 0 = the latest; optional), onClick }]
 * Tiles are sized by n (a floor keeps a map played once readable) and laid out at the box's real size, so they
 * stay close to square however wide the page is.
 */
export function mapMosaic(maps) {
  const shown = maps.filter((m) => m.n > 0).sort((a, b) => b.n - a.n);
  const total = shown.reduce((s, m) => s + m.n, 0) || 1;
  const box = el('div', 'mm');
  box.setAttribute('role', 'list');
  const floor = Math.max(...shown.map((m) => m.n)) * 0.45;
  const tiles = shown.map((m) => {
    const share = m.n / total;
    const delta = m.lately == null ? 0 : m.lately - share;
    const rate = m.decided ? m.wins / m.decided : null;
    const tile = el('button', 'mm-tile');
    tile.type = 'button';
    tile.setAttribute('role', 'listitem');
    if (m.image) tile.style.setProperty('--art', `url("${m.image}")`);
    tile.style.setProperty('--rate', rateColor(rate));
    const head = el('span', 'mm-head');
    head.append(el('b', 'mm-share', pct(share)), el('span', 'mm-name', m.name));
    const trend = Math.abs(delta) < 0.04 ? null : delta > 0 ? 'up' : 'down';
    const foot = el('span', 'mm-foot');
    if (trend) foot.append(el('span', `mm-trend is-${trend}`, `${trend === 'up' ? '▲' : '▼'} ${pct(m.lately)} lately`));
    const won = el('span', 'mm-rate', `${pct(rate)} won`);
    won.style.color = rateColor(rate, { text: true });
    foot.append(won, el('span', 'mm-ago', `${m.n} games`));
    if (m.ago != null) foot.append(el('span', 'mm-ago', m.ago === 0 ? 'last match' : `${m.ago} ago`));
    tile.append(head, foot);
    const lines = [[m.name], [`${m.n} of ${total}`, `matches (${pct(share)}${m.lately == null ? '' : `, ${pct(m.lately)} of the latest 20`})`], [pct(rate), `won (${m.wins}–${m.decided - m.wins})`], ...(m.ago == null ? [] : [[null, m.ago === 0 ? 'played last match' : `last played ${m.ago} match${m.ago > 1 ? 'es' : ''} ago`]])];
    tile.setAttribute('aria-label', lines.map((l) => l.filter(Boolean).join(' ')).join(', '));
    hover(tile, lines);
    tile.addEventListener('click', m.onClick);
    box.append(tile);
    return { m, tile, value: Math.max(m.n, floor) };
  });
  // lay out at the real size (and again when it changes)
  const layout = (W, H) => {
    if (!W || !H) return;
    for (const { tile, x, y, w, h } of squarify(tiles, 0, 0, W, H).map((t) => ({ ...t, tile: t.tile }))) {
      Object.assign(tile.style, { left: `${(x / W) * 100}%`, top: `${(y / H) * 100}%`, width: `${(w / W) * 100}%`, height: `${(h / H) * 100}%` });
      tile.classList.toggle('is-small', w < 130 || h < 100); // name and share only
    }
  };
  layout(1200, 330); // a first guess, before the box is on the page
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(([e]) => layout(e.contentRect.width, e.contentRect.height)).observe(box);
  return box;
}

// The Replays page under the filters: an overview, a grid of cards (maps, team comps, tanks, classes, people,
// enemy tanks, when you play, how often) and the match list. site/analyzer.js keeps the state and the controls
// and rebuilds this on every change; `view` carries what the page reads and calls back into:
// { state, vehicles, idx, render(), drill(filter, value), openShare(code, name) }.
import { el } from './dom.js';
import { icon } from './icons.js';
import { analyze, me, partyLetters, partyOf } from './replay-stats.js';
import { MAP_ART } from './images/maps/index.js';
import { compField } from './comp-field.js';
import { mapMosaic } from './map-mosaic.js';
import { PARTY_COLORS } from './share-code.js';
import { dayColumns, weekHeatmap, healthChart, pct, record, legend, sortTable, rateCell, thumbName, ring, formStrip, rotation, compGlyph, rateColor, ratioColor } from './charts.js';

// ---------- small pieces ----------
// A button: an optional icon, then its label (null: none, the caller fills it).
export function button(label, iconName, onClick, cls) {
  const b = el('button', cls);
  b.type = 'button';
  if (iconName) b.append(icon(iconName));
  if (label != null) b.append(document.createTextNode(label));
  b.addEventListener('click', onClick);
  return b;
}

const WHEN = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
export const when = (t) => new Date(t).toLocaleString([], WHEN);
const mmss = (t) => { const r = Math.round(t); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };

const MAPS = new Set(MAP_ART); // the maps with art, written by scripts/assets.py
const mapSlug = (name) => String(name ?? '').toLowerCase().trim().replace(/\s+/g, '-');
const mapArt = (name, mini = false) => (MAPS.has(mapSlug(name)) ? `images/maps/${mapSlug(name)}${mini ? '-mini' : ''}.webp` : null);

// A match's outcome: its label and the classes of its tag. Ahead and behind: left early, counted by health.
const RESULT = { win: ['Win', 'is-win'], loss: ['Loss', 'is-loss'], ahead: ['Ahead', 'is-win is-likely'], behind: ['Behind', 'is-loss is-likely'] };
const RESULT_ORDER = { win: 4, ahead: 3, behind: 2, loss: 1 };
// how a match ended, from its scoreboard
const END = { eliminated: 'Wiped out', captured: 'Base captured', time: 'Time out' };
// how it ended, from your side, as the game's scoreboard puts it
const endText = (cond, outcome) => ({
  eliminated: outcome === 'win' ? 'Enemy team destroyed' : 'Your team destroyed',
  captured: outcome === 'win' ? 'Enemy base captured' : 'Your base captured',
  time: 'Time ran out',
})[cond] ?? 'Match over';
const resultLabel = (outcome) => (RESULT[outcome] ?? ['No result'])[0];

const tallyTip = (t, what) => [[pct(t.rate), `won ${what}`], [null, `${record(t)} of ${t.n} match${t.n > 1 ? 'es' : ''}${t.n - t.decided ? `, ${t.n - t.decided} without a result` : ''}`]];
// few matches: faded, since 1–0 says little
const thin = (r) => ((r.n ?? 99) < 5 ? 'is-thin' : null);

// A bar for a share (0..1) inside a figure; the colour, if given, says good or bad.
function meter(tag, cls, share, color) {
  const box = el(tag, cls);
  const fill = el('i');
  fill.style.width = `${Math.round(Math.min(1, share) * 100)}%`;
  if (color) fill.style.background = color;
  box.append(fill);
  return box;
}
const tinted = (node, color) => { node.style.color = color; return node; };

function card(title, sub, ...content) {
  const c = el('section', 'rp-card card');
  const head = el('header', 'rp-card-head');
  head.append(el('h2', null, title));
  if (sub) head.append(el('p', 'sub', sub));
  c.append(head, ...content);
  return c;
}
const badge = (text, cls = 'rp-badge') => el('span', cls, text);

// ---------- the page ----------
export function renderPage(view, list) {
  const a = analyze(list, { likely: view.state.likely, vehicles: view.vehicles });
  const overall = a.all.rate ?? 0.5; // this view's win rate: the tick on every rate bar
  const { state } = view;
  const ctx = {
    ...view,
    tankArt: (id) => (view.vehicles.has(id) ? `images/vehicles/${id}-s.webp` : null),
    // a sortable table that keeps its sort through re-renders
    table: (id, columns, rows, opts = {}) => sortTable(columns, rows, {
      rowClass: thin, ...opts, sort: state.sorts[id] ?? opts.sort, onSort: (s) => { state.sorts[id] = s; },
    }),
    cols: {
      n: { key: 'n', label: 'Matches', num: true, bar: true },
      rate: (what) => ({ key: 'rate', label: 'Won', num: true, cell: (t) => rateCell(t.rate, tallyTip(t, what(t)), overall) }),
      wl: { key: 'wins', label: 'W–L', num: true, wide: true, cell: (t) => `${t.wins}–${t.losses}` },
    },
    overall,
  };
  const grid = el('div', 'rp-grid');
  const span = (node, n) => { node.classList.add(`span-${n}`); return node; };
  grid.append(
    span(mapsCard(ctx, a), 12),
    span(compsCard(ctx, a), 12),
    span(tanksCard(ctx, a), 7),
    span(classesCard(ctx, a), 5),
    span(peopleCard(ctx, 'mates', 'Teammates', a.mates, 'with'), 6),
    span(peopleCard(ctx, 'foes', 'Opponents', a.foes, 'against', [{ key: 'killedByMe', label: 'Killed', num: true, wide: true, bar: true }]), 6),
    span(enemyTanksCard(ctx, a), 7),
    span(card('When you play', `${a.days.length} day${a.days.length > 1 ? 's' : ''}`, weekHeatmap(a.hourWeek), dayColumns(a.days, { height: 110 })), 5),
    span(howOftenCard(a), 12),
  );
  return [overview(ctx, a, list), grid, matchList(ctx, list)];
}

// ---------- overview: win rate, recent form and a few numbers, over the art of the map played most ----------
function overview({ state, vehicles, render }, a, list) {
  const box = el('section', 'rp-hero');
  const art = a.byMap[0] && mapArt(a.byMap[0].label);
  if (art) box.style.setProperty('--hero-art', `url("${art}")`);
  const dial = el('div', 'rp-hero-dial');
  dial.append(ring(a.all.rate, { sub: record({ ...a.all, likely: 0 }), color: rateColor(a.all.rate) }));

  const mid = el('div', 'rp-hero-mid');
  const title = el('h2', 'rp-hero-title', a.days.length ? `${a.all.n} matches over ${a.days.length} day${a.days.length > 1 ? 's' : ''}` : `${a.all.n} matches`);
  const recent = a.order.slice(-40);
  const last = a.order.at(-1)?.counted;
  let streak = 0;
  for (let i = a.order.length - 1; i >= 0 && last && a.order[i].counted === last; i--) streak++;
  const form = formStrip(recent.map(({ match: m, result }) => ({
    result,
    tip: [[resultLabel(result), `on ${m.map}`], [null, `${vehicles.get(me(m)?.tank)?.name ?? '?'} · ${when(m.startedAt)}`]],
    // open the match at the top of the list
    onClick: () => { state.open = m.key; state.sorts.matches = { key: 'when', dir: 'desc' }; render(); document.getElementById('rp-matches')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
  })));
  const formHead = el('p', 'rp-form-head');
  formHead.append(el('span', null, `Last ${recent.length} of these`), el('span', 'rp-form-streak', !last ? '' : streak > 1 ? `${streak} ${last === 'win' ? 'wins' : 'losses'} in a row` : `Last match: ${last === 'win' ? 'a win' : 'a loss'}`));
  mid.append(title, formHead, form, legend([['win', 'Win'], ['loss', 'Loss'], ['likely', 'Left early: ahead or behind'], ['none', 'No result']]));

  // numbers, each with a scale: colour says good or bad, the bar how much
  const stats = el('dl', 'rp-hero-stats');
  const stat = (label, value, { color, fill, sub } = {}) => {
    const d = el('div');
    const dd = el('dd', null, value);
    if (color) tinted(dd, color);
    d.append(el('dt', null, label), dd);
    if (fill != null) d.append(meter('dd', 'rp-kpi-bar', fill, color));
    if (sub) d.append(el('dd', 'sub', sub));
    stats.append(d);
  };
  const n = a.all.n;
  const hours = a.seconds / 3600;
  const survived = a.known ? a.alive / a.known : null;
  const partyShare = n ? a.party.n / n : null;
  const recorded = list.filter((m) => m.outcome === 'win' || m.outcome === 'loss').length;
  stat('K/D', a.kd.toFixed(2), { color: ratioColor(a.kd, { text: true }), fill: a.kd / 2, sub: `${a.kills} K · ${a.deaths} D` });
  // damage comes from the scoreboard, so only from matches you stayed to the end of
  const scored = list.map((m) => me(m)?.score).filter(Boolean);
  if (scored.length) {
    const dmg = scored.reduce((t, sc) => t + sc.damage, 0) / scored.length;
    stat('Damage / match', Math.round(dmg).toLocaleString(), { fill: dmg / 2000, sub: `${Math.max(...scored.map((sc) => sc.damage)).toLocaleString()} best · ${scored.length} games` });
  } else stat('Kills / match', (a.kills / Math.max(1, n)).toFixed(2), { fill: a.kills / Math.max(1, n) / 2, sub: `${a.mostKills?.kills ?? 0} best` });
  stat('Survived', pct(survived), { color: rateColor(survived, { text: true }), fill: survived, sub: `${a.alive}/${a.known}` });
  stat('Party games', pct(partyShare), { fill: partyShare, sub: `party WR ${pct(a.party.rate)} · solo WR ${pct(a.solo.rate)}` });
  stat('Played', hours >= 1 ? `${hours.toFixed(1)} h` : `${Math.round(a.seconds / 60)} m`, { sub: `${Math.round(a.seconds / 60 / Math.max(1, n))} min avg` });
  stat('Saw the end', pct(n ? recorded / n : null), { fill: n ? recorded / n : 0, sub: `${recorded}/${n}` });
  box.append(dial, mid, stats);
  return box;
}

// ---------- the cards ----------
// Each map as a strip of the matches it came up in; the maps played most lately first.
function mapsCard({ drill, onShareMaps }, a) {
  const N = a.order.length;
  const recentN = Math.min(20, N);
  const recentMaps = a.order.slice(-recentN).map((o) => o.match.map);
  const ticks = new Map();
  a.order.forEach((o, i) => { if (!ticks.has(o.match.map)) ticks.set(o.match.map, new Set()); ticks.get(o.match.map).add(i); });
  const days = [];
  a.order.forEach((o, i) => {
    const d = new Date(o.match.startedAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
    if (days.at(-1)?.label !== d) days.push({ label: d, start: i });
  });
  const order = a.order.map((o) => ({ result: o.result, resultLabel: resultLabel(o.result), when: when(o.match.startedAt) }));
  const rows = a.byMap.map((t) => ({
    label: t.label, image: mapArt(t.label), n: t.n, rate: t.rate,
    share: t.n / Math.max(1, N), recentShare: recentMaps.filter((x) => x === t.label).length / Math.max(1, recentN),
    ticks: ticks.get(t.label) ?? new Set(), onClick: drill('map', t.label),
  })).sort((x, y) => y.recentShare - x.recentShare || y.n - x.n);
  // the mosaic: how the matches shown split between maps, each tile its map's art, sized by its share
  const tiles = a.byMap.map((t) => {
    const at = [...(ticks.get(t.label) ?? [])];
    return {
      name: t.label, image: mapArt(t.label), n: t.n, lately: N > recentN ? recentMaps.filter((x) => x === t.label).length / recentN : null,
      wins: a.order.filter((o, i) => ticks.get(t.label)?.has(i) && o.counted === 'win').length,
      decided: a.order.filter((o, i) => ticks.get(t.label)?.has(i) && o.counted).length,
      ago: N - 1 - Math.max(...at), onClick: drill('map', t.label),
    };
  });
  const c = card('Maps', `${N} matches · ${a.byMap.length} maps`, mapMosaic(tiles), rotation(rows, order, { days, recent: recentN }));
  if (onShareMaps) c.querySelector('.rp-card-head').append(button('Share maps', 'link', (e) => onShareMaps(e.currentTarget), 'rp-card-share'));
  return c;
}

// Light / medium / heavy mixes on a triangle (your side, the enemy's or both) and in a table; picking one in
// either marks it in both.
function compsCard({ state, render, table, overall, vehicles }, a) {
  const side = state.compSide === 'enemy' ? 'enemy' : 'mine';
  const N = a.order.length;
  // every team on the side shown: its light / medium / heavy count, whether you won, and if it was lately
  const classOf = (p) => vehicles.get(p.tank)?.classId;
  const teams = [];
  let size = 8;
  a.order.forEach((o, i) => {
    const mine = me(o.match);
    if (!mine) return;
    const list = o.match.players.filter((p) => (p.team === mine.team) === (side === 'mine'));
    const n = (c) => list.filter((p) => classOf(p) === c).length;
    const [l, m, h] = [n('light'), n('medium'), n('heavy')];
    if (l + m + h !== list.length || !list.length) return;
    size = list.length;
    teams.push({ l, m, h, won: o.counted === 'win' ? true : o.counted === 'loss' ? false : null, recent: i >= N - 20 });
  });
  const pick = (key) => { state.compPick = state.compPick === key ? null : key; render(); };
  const toggle = el('div', 'rp-seg');
  toggle.setAttribute('role', 'group');
  toggle.setAttribute('aria-label', 'Which team');
  for (const [k, label] of [['mine', 'Your team'], ['enemy', 'Enemy team']]) {
    const b = button(label, null, () => { state.compSide = k; render(); });
    b.setAttribute('aria-pressed', String(side === k));
    toggle.append(b);
  }
  const tri = compField(teams.filter((t) => t.l + t.m + t.h === size), {
    size, picked: state.compPick, onPick: pick,
    title: `${side === 'mine' ? 'Your' : 'Enemy'} team compositions: light, medium and heavy tanks, coloured by your win rate`,
  });
  const rows = [...a.comps.values()].map((c) => ({
    key: c.key, l: c.l, m: c.m, h: c.h,
    mineN: c.mine.n, mineRate: c.mine.rate, mine: c.mine, enemyN: c.enemy.n, enemyRate: c.enemy.rate, enemy: c.enemy,
    n: c.mine.n + c.enemy.n, last: Math.max(c.last.mine, c.last.enemy),
  }));
  const t = table('comps', [
    { key: 'h', label: 'Mix', value: (r) => r.h * 100 + r.m * 10 + r.l, cell: (r) => compGlyph(r.l, r.m, r.h) },
    { key: 'n', label: 'Teams', num: true, bar: true },
    { key: 'mineN', label: 'Yours', num: true, wide: true },
    { key: 'mineRate', label: 'Won with', num: true, cell: (r) => rateCell(r.mineRate, r.mine.n ? tallyTip(r.mine, 'with this mix') : null, overall) },
    { key: 'enemyN', label: 'Enemy', num: true, wide: true },
    { key: 'enemyRate', label: 'Won against', num: true, cell: (r) => rateCell(r.enemyRate, r.enemy.n ? tallyTip(r.enemy, 'against this mix') : null, overall) },
    { key: 'last', label: 'Last seen', num: true, wide: true, cell: (r) => when(a.order[r.last].match.startedAt) },
  ], rows, { sort: { key: 'n', dir: 'desc' }, limit: 10, rowClass: (r) => [r.key === state.compPick && 'is-picked', thin(r)].filter(Boolean).join(' ') || null, onRow: (r) => pick(r.key), label: 'Team mixes' });
  const box = el('div', 'rp-comps');
  const left = el('div', 'rp-comps-chart');
  left.append(toggle, tri);
  box.append(left, t);
  return card('Team comps', `${teams.length} ${side === 'mine' ? 'of your' : 'enemy'} teams · size: how often · colour: your win rate ${side === 'mine' ? 'with' : 'against'}`, box);
}

function tanksCard({ vehicles, table, cols, drill, tankArt }, a) {
  const kd = (t) => (t.deaths ? t.kills / t.deaths : t.kills);
  const t = table('tanks', [
    { key: 'label', label: 'Tank', cell: (t) => thumbName(tankArt(t.id), t.label, { sub: vehicles.get(t.id)?.classLabel }) },
    cols.n,
    cols.rate((t) => `in the ${t.label}`),
    cols.wl,
    { key: 'kd', label: 'K/D', num: true, value: kd, cell: (t) => tinted(el('b', 'st-kd', kd(t).toFixed(2)), ratioColor(kd(t), { text: true })) },
  ], a.byTank, { sort: { key: 'n', dir: 'desc' }, limit: 8, onRow: (t) => drill('tank', t.id)(), label: 'Your tanks' });
  return card('Your tanks', `${a.byTank.length} tanks`, t);
}

// A tile per class, then solo and in a party: win rate, share of matches, record. A click filters by it.
function classesCard({ state, drill }, a) {
  const classes = el('div', 'rp-classes');
  const tile = (t, kind, filter, id) => {
    const b = button(null, null, drill(filter, id), `rp-class is-${kind}${state.filters[filter] === id ? ' is-on' : ''}`);
    b.append(
      el('span', 'rp-class-name', t.label),
      tinted(el('b', null, pct(t.rate)), rateColor(t.rate, { text: true })),
      meter('span', 'rp-class-share', a.all.n ? t.n / a.all.n : 0),
      el('small', null, `${t.n} · ${t.wins}–${t.losses}`),
    );
    classes.append(b);
  };
  for (const t of a.byClass) tile(t, t.id, 'cls', t.id);
  tile({ ...a.solo, label: 'Solo WR' }, 'plain', 'party', 'solo');
  tile({ ...a.party, label: 'Party WR' }, 'plain', 'party', 'party');
  return card('Classes and parties', null, classes);
}

// Players met twice or more, with you (`what` = 'with') or against you.
function peopleCard({ table, cols }, id, title, rows, what, extra = []) {
  const t = table(id, [
    { key: 'label', label: 'Player', cell: (t) => { const s = el('span', 'rp-person'); s.append(el('span', null, t.label)); if (t.party) s.append(badge(`party ×${t.party}`, 'rp-badge is-party')); if (t.clan) s.append(badge(t.clan)); return s; } },
    cols.n, cols.rate((t) => `${what} ${t.label}`), cols.wl, ...extra,
  ], rows, { sort: { key: 'n', dir: 'desc' }, limit: 10, empty: 'Nobody twice yet.', label: id });
  return card(title, `${rows.length} met 2+ times`, t);
}

function enemyTanksCard({ vehicles, table, cols, tankArt }, a) {
  const t = table('enemy', [
    { key: 'label', label: 'Enemy tank', cell: (t) => thumbName(tankArt(t.id), t.label, { sub: vehicles.get(t.id)?.classLabel }) },
    { key: 'n', label: 'Matches', num: true, bar: true },
    { key: 'seen', label: 'Seen', num: true, wide: true },
    cols.rate((t) => `against teams with a ${t.label}`),
    cols.wl,
  ], a.enemyTanks, { sort: { key: 'n', dir: 'desc' }, limit: 10, label: 'Enemy tanks' });
  return card('Enemy tanks', 'your win rate when they brought one', t);
}

// How often things happen: one share each, with a bar; then a few records.
const FACTS = [
  ['firstDead', 'First to die'],
  ['wipedFirst', 'Lost first tank, won'],
  ['comeback', 'Comeback from behind'],
  ['survived', 'Alive at the end'],
  ['multiKill', '2+ kills'],
  ['leftEarly', 'Left early'],
  ['metAgain', 'Met an enemy again'],
  ['clanStack', '3+ enemies in a clan'],
  ['sameTankStack', '3 of one enemy tank'],
  ['exactBuilds', 'Builds read exactly'],
];
function howOftenCard(a) {
  const facts = el('ul', 'rp-facts');
  for (const [k, label] of FACTS) {
    const [count, total] = a.facts[k];
    const li = el('li', 'rp-fact');
    li.append(el('b', null, pct(total ? count / total : null)), el('span', null, label), meter('span', 'rp-fact-meter', total ? count / total : 0), el('small', null, `${count}/${total}`));
    facts.append(li);
  }
  const records = el('ul', 'rp-facts rp-records');
  const add = (value, label, sub) => { const li = el('li', 'rp-fact is-record'); li.append(el('b', null, value), el('span', null, label), el('small', null, sub)); records.append(li); };
  if (a.mostKills?.kills) add(String(a.mostKills.kills), 'Most kills', a.mostKills.match.map);
  if (a.longest) add(mmss(a.longest.seconds), 'Longest', a.longest.map);
  for (const v of a.victims.slice(0, 2)) add(`×${v.count}`, 'Killed most', v.name);
  return card('How often', `${a.all.n} matches`, facts, records);
}

// ---------- match list, with each match's teams and health over time ----------
function matchList(ctx, list) {
  const { state, vehicles, table, tankArt } = ctx;
  const c = card('Matches', `${list.length}`);
  c.id = 'rp-matches';
  const rows = list.map((m) => {
    const mine = me(m);
    return {
      m, key: m.key, when: m.startedAt, map: m.map, tank: vehicles.get(mine?.tank)?.name ?? '', tankId: mine?.tank,
      result: RESULT_ORDER[m.outcome] ?? 0, kills: m.players.filter((p) => p.killedBy === mine?.name).length,
      died: mine?.diedAt ?? null, seconds: m.seconds ?? 0, party: partyOf(m).map((p) => p.name).join(', '),
      damage: mine?.score?.damage ?? null, spotting: mine?.score?.spotting ?? null,
    };
  });
  c.append(table('matches', [
    { key: 'when', label: 'When', cell: (r) => when(r.when) },
    { key: 'map', label: 'Map', cell: (r) => thumbName(mapArt(r.map), r.map, { kind: 'map' }) },
    { key: 'tank', label: 'Your tank', cell: (r) => thumbName(tankArt(r.tankId), r.tank || '–') },
    { key: 'result', label: 'Result', num: true, cell: (r) => {
      const [label, cls] = RESULT[r.m.outcome] ?? ['–', ''];
      const tag = el('span', `rp-result ${cls}`, label);
      if (r.m.outcome === 'ahead' || r.m.outcome === 'behind') tag.title = `You left before the end; your team was ${r.m.outcome} on health then`;
      const how = END[r.m.end?.condition];
      if (!how) return tag;
      const box = el('span', 'rp-result-how');
      box.append(tag, el('small', null, how));
      return box;
    } },
    { key: 'damage', label: 'Damage', num: true, bar: true },
    { key: 'spotting', label: 'Assist', num: true, bar: true, wide: true },
    { key: 'kills', label: 'Kills', num: true, wide: true },
    { key: 'died', label: 'Died at', num: true, wide: true, cell: (r) => (r.died == null ? 'alive' : mmss(r.died)) },
    { key: 'seconds', label: 'Recorded', num: true, wide: true, cell: (r) => mmss(r.seconds) },
    { key: 'party', label: 'Party', cls: 'rp-party-cell', wide: true },
  ], rows, {
    sort: { key: 'when', dir: 'desc' }, limit: 40, label: 'Matches',
    rowClass: (r) => `rp-match is-${r.m.outcome ?? 'none'}`,
    onRow: (r) => { state.open = state.open === r.key ? null : r.key; },
    detail: (r) => (state.open === r.key ? matchDetail(ctx, r.m) : null),
  }));
  return c;
}

// A match laid out like the game's own scoreboard: team kills at the sides, the result in the middle, then
// both teams (yours left, the enemy mirrored right), each sorted by contribution (damage + spotting assist).
function matchDetail({ vehicles, idx, openShare, onShareMatch, shareOpts, onShareOpt }, m) {
  const mine = me(m);
  const box = el('div', 'rp-detail-box');
  const parties = partyLetters(m);
  const myTeam = mine?.team ?? m.teams[0]?.team;
  const sides = [myTeam, ...m.teams.map((t) => t.team).filter((t) => t !== myTeam)];
  const killsOf = (team) => m.players.filter((p) => p.team === team).reduce((sum, p) => sum + (p.score ? p.score.kills : m.players.filter((q) => q.killedBy === p.name).length), 0);
  const contribution = (p) => (p.score ? p.score.damage + p.score.spotting : -1);

  // header: map and your team's kills | how it ended and the result | length and the enemy's kills
  const head = el('div', `sb-head is-${m.outcome ?? 'none'}`);
  const side = (cls, small, big) => { const d = el('div', cls); d.append(el('span', 'sb-small', small), el('b', 'sb-big', String(big))); return d; };
  const mid = el('div', 'sb-mid');
  mid.append(el('span', 'sb-how', m.end ? endText(m.end.condition, m.outcome) : m.outcome === 'ahead' || m.outcome === 'behind' ? `You left ${m.outcome} on health` : 'Recording stopped'),
    el('b', 'sb-result', ({ win: 'Victory', loss: 'Defeat', ahead: 'Ahead', behind: 'Behind' })[m.outcome] ?? 'Match'));
  head.append(side('sb-side is-ally', m.map, killsOf(sides[0])), mid, side('sb-side is-enemy', mmss(m.end?.seconds ?? m.seconds), killsOf(sides[1])));
  box.append(head);

  const board = el('div', 'sb-board');
  sides.forEach((team, si) => {
    const col = el('div', `sb-team ${si ? 'is-enemy' : 'is-ally'}`);
    const th = el('div', 'sb-row sb-labels');
    th.append(el('span', 'sb-who', si ? 'Enemy team' : 'Ally team'), el('span', 'sb-n', 'Damage'), el('span', 'sb-plus', '+'), el('span', 'sb-n', 'Assist'), el('span', 'sb-n', 'Blocked'), el('span', 'sb-n', 'Kills'), el('span'));
    col.append(th);
    const members = m.players.filter((p) => p.team === team).sort((x, y) => contribution(y) - contribution(x) || (x.diedAt == null) - (y.diedAt == null) || x.name.localeCompare(y.name));
    for (const p of members) {
      const dead = p.diedAt != null;
      const letter = parties.get(p.party);
      const row = el('div', `sb-row sb-player${p.me ? ' is-me' : ''}${dead ? ' is-dead' : ''}${letter ? ' in-party' : ''}`);
      // a party's rows share a colour: a band at the tank and the letter badge
      if (letter) row.style.setProperty('--party', PARTY_COLORS[(letter.charCodeAt(0) - 65) % PARTY_COLORS.length]);
      const tank = vehicles.get(p.tank);
      const art = el('span', `sb-tank is-${tank?.classId ?? 'none'}`);
      if (tank) { const im = el('img'); im.src = `images/vehicles/${tank.id}-s.webp`; im.alt = ''; im.loading = 'lazy'; art.append(im); }
      const who = el('span', 'sb-who');
      const name = el('span', 'sb-name');
      if (letter) { const tag = el('i', 'sb-party', letter); tag.title = `Party ${letter}: queued together`; name.append(tag); }
      // a shared match leaves out names other than the sharer's party: show those blurred
      // a shared match without this player's name: their tank stands in for it
      if (p.hidden) name.append(el('b', 'sb-anon', tank?.name ?? 'Player'));
      else name.append(el('b', null, p.name));
      const sub = [p.clan ? `[${p.clan}]` : null, p.hidden ? null : tank?.name, idx.talentById.get(p.keystone)?.name].filter(Boolean).join(' · ');
      const by = p.killedBy && !p.killedBy.startsWith('hidden-') ? ` · by ${p.killedBy}` : '';
      const fate = dead && typeof p.diedAt === 'number' ? `out at ${mmss(p.diedAt)}${by}` : dead && by ? `out${by}` : null; // dimmed rows already say out
      who.append(name, el('small', null, [sub, fate].filter(Boolean).join(' · ')));
      const sc = p.score;
      const num = (v, cls = '') => el('span', `sb-n ${cls}`, sc ? (v ? v.toLocaleString() : '–') : '');
      const kills = sc ? sc.kills : m.players.filter((q) => q.killedBy === p.name).length;
      row.append(art, who, num(sc?.damage, 'sb-dmg'), el('span', 'sb-plus', sc ? '+' : ''), num(sc?.spotting), num(sc?.blocked), el('span', 'sb-n sb-kills', kills ? String(kills) : '–'));
      if (p.build) {
        const open = button('Build', null, (e) => { e.stopPropagation(); openShare(p.build, p.name); }, 'sb-build');
        open.title = p.exact ? `Open ${p.name}'s build (every rank read from the replay)` : `Open ${p.name}'s build (some ranks guessed)`;
        row.append(open);
      } else row.append(el('span', 'sb-build-gap')); // keeps the columns lined up
      col.append(row);
    }
    board.append(col);
  });
  box.append(board);

  // under it: health over time, and sharing
  const foot = el('div', 'sb-foot');
  if (m.teams.some((t) => (t.healthOverTime?.length ?? 0) > 1)) foot.append(healthChart(m.teams, myTeam, { diedAt: typeof mine?.diedAt === 'number' ? mine.diedAt : null, seconds: m.seconds }));
  else foot.classList.add('is-bare');
  const note = el('div', 'sb-note');
  note.append(el('p', 'rp-detail-meta', [m.mode, new Date(m.startedAt).toLocaleString(), `${mmss(m.seconds)} recorded`, m.end ? null : 'left early: no scoreboard'].filter(Boolean).join(' · ')));
  if (onShareMatch) {
    // what the link carries besides the scoreboard; your party's names always go
    const opts = el('div', 'sb-share-opts');
    for (const [key, text] of [['names', 'Other names'], ['clans', 'Clans'], ['keystones', 'Keystones'], ['killers', 'Who killed whom'], ['health', 'Health graph']]) {
      const lab = el('label', 'sb-opt');
      const box = el('input'); box.type = 'checkbox'; box.checked = !!shareOpts?.[key];
      box.addEventListener('change', () => onShareOpt?.(key, box.checked));
      box.addEventListener('click', (e) => e.stopPropagation());
      lab.addEventListener('click', (e) => e.stopPropagation());
      lab.append(box, el('span', null, text));
      opts.append(lab);
    }
    note.append(button('Share this match', 'link', (e) => { e.stopPropagation(); onShareMatch(m, e.currentTarget); }, 'sb-share'), opts);
  }
  foot.append(note);
  box.append(foot);
  return box;
}

// ---------- shared links: someone's stats or one match, read-only ----------
const rateOf = ([, w, l]) => (w + l ? w / (w + l) : null);
const tallyOf = ([n, wins, losses], extra = {}) => ({ n, wins, losses, decided: wins + losses, rate: wins + losses ? wins / (wins + losses) : null, ...extra });

/** A shared stats snapshot (site/share-stats.js) as a page: the overview, tanks, maps and classes. */
export function renderSharedStats(view, d) {
  const { vehicles, table } = sharedCtx(view);
  const [n, w, l] = d.all;
  const hero = el('section', 'rp-hero');
  const art = mapArt(d.maps?.[0]?.[0]);
  if (art) hero.style.setProperty('--hero-art', `url("${art}")`);
  const dial = el('div', 'rp-hero-dial');
  dial.append(ring(rateOf(d.all), { sub: `${w}–${l}`, color: rateColor(rateOf(d.all)) }));
  const mid = el('div', 'rp-hero-mid');
  const from = new Date(d.from).toLocaleDateString([], { month: 'short', day: 'numeric' }), to = new Date(d.to).toLocaleDateString([], { month: 'short', day: 'numeric' });
  mid.append(el('h2', 'rp-hero-title', `${d.who || 'Player'} · ${n} matches`), el('p', 'rp-form-head', `${d.range} · ${from}${to !== from ? ` – ${to}` : ''}`));
  mid.append(formStrip([...String(d.form ?? '')].map((ch) => {
    const result = ({ W: 'win', L: 'loss', A: 'ahead', B: 'behind' })[ch] ?? null;
    return { result, tip: [[resultLabel(result)]] };
  })));
  const stats = el('dl', 'rp-hero-stats');
  const stat = (label, value, { color, fill, sub } = {}) => {
    const box = el('div');
    box.append(el('dt', null, label), tinted(el('dd', null, value), color ?? ''));
    if (fill != null) box.append(meter('dd', 'rp-kpi-bar', fill, color));
    if (sub) box.append(el('dd', 'sub', sub));
    stats.append(box);
  };
  const [kills, deaths] = d.kd;
  const kd = deaths ? kills / deaths : kills;
  stat('K/D', kd.toFixed(2), { color: ratioColor(kd, { text: true }), fill: kd / 2, sub: `${kills} K · ${deaths} D` });
  if (d.dmg) stat('Damage / match', d.dmg[0].toLocaleString(), { fill: d.dmg[0] / 2000, sub: `${d.dmg[3].toLocaleString()} best · ${d.dmg[2]} games` });
  const surv = d.surv[1] ? d.surv[0] / d.surv[1] : null;
  stat('Survived', pct(surv), { color: rateColor(surv, { text: true }), fill: surv, sub: `${d.surv[0]}/${d.surv[1]}` });
  stat('Party WR', pct(rateOf(d.party)), { color: rateColor(rateOf(d.party), { text: true }), sub: `${d.party[0]} matches` });
  stat('Solo WR', pct(rateOf(d.solo)), { color: rateColor(rateOf(d.solo), { text: true }), sub: `${d.solo[0]} matches` });
  if (d.dmg) stat('Assist / match', d.dmg[1].toLocaleString(), { fill: d.dmg[1] / 1500 });
  hero.append(dial, mid, stats);

  const total = d.maps.reduce((s, m) => s + m[1], 0) || 1;
  const maps = card('Maps', `${total} matches · ${d.maps.length} maps`, mapMosaic(d.maps.map(([name, mn, mw, ml]) => ({
    name, image: mapArt(name), n: mn, wins: mw, decided: mw + ml, ago: null, onClick: () => {},
  }))));
  const tanks = card('Tanks', `${d.tanks.length} most played`, table('shared-tanks', [
    { key: 'label', label: 'Tank', cell: (t) => thumbName(t.id && vehicles.has(t.id) ? `images/vehicles/${t.id}-s.webp` : null, t.label, { sub: vehicles.get(t.id)?.classLabel }) },
    { key: 'n', label: 'Matches', num: true, bar: true },
    { key: 'rate', label: 'Won', num: true, cell: (t) => rateCell(t.rate, null, rateOf(d.all)) },
    { key: 'wins', label: 'W–L', num: true, wide: true, cell: (t) => `${t.wins}–${t.losses}` },
    { key: 'kd', label: 'K/D', num: true, cell: (t) => tinted(el('b', 'st-kd', t.kd.toFixed(2)), ratioColor(t.kd, { text: true })) },
  ], d.tanks.map(([id, tn, tw, tl, k, dd]) => tallyOf([tn, tw, tl], { id, label: vehicles.get(id)?.name ?? id, kd: dd ? k / dd : k })), { sort: { key: 'n', dir: 'desc' } }));
  const classes = el('div', 'rp-classes');
  for (const [id, cn, cw, cl] of d.cls) {
    const t = tallyOf([cn, cw, cl]);
    const b = el('div', `rp-class is-${id}`);
    b.append(el('span', 'rp-class-name', id[0].toUpperCase() + id.slice(1)), tinted(el('b', null, pct(t.rate)), rateColor(t.rate, { text: true })), meter('span', 'rp-class-share', cn / Math.max(1, n)), el('small', null, `${cn} · ${cw}–${cl}`));
    classes.append(b);
  }
  const grid = el('div', 'rp-grid');
  for (const [node, span] of [[maps, 12], [tanks, 7], [card('Classes', null, classes), 5]]) { node.classList.add(`span-${span}`); grid.append(node); }
  return [hero, grid];
}

/** A shared match: the scoreboard view, without build links (they don't fit in a link). */
export function renderSharedMatch(view, m) {
  const c = card('Match', `${m.map} · ${new Date(m.startedAt).toLocaleString([], WHEN)}`);
  c.append(matchDetail({ ...sharedCtx(view), openShare: () => {} }, m));
  return [c];
}

function sharedCtx(view) {
  return {
    ...view,
    table: (id, columns, rows, opts = {}) => sortTable(columns, rows, { rowClass: thin, ...opts }),
  };
}

/** Shared map frequency: the mosaic (share of the matches shown) and when each map came up (latest 60). */
export function renderSharedMaps(view, d) {
  const total = d.maps.reduce((s, m) => s + m[1], 0) || 1;
  const seq = d.seq ?? [], res = String(d.res ?? '');
  const N = seq.length, recentN = Math.min(20, N);
  const tiles = d.maps.map(([name, n, w, l], i) => {
    const last = seq.lastIndexOf(i);
    return { name, image: mapArt(name), n, lately: N > recentN ? seq.slice(-recentN).filter((x) => x === i).length / recentN : null, wins: w, decided: w + l, ago: last < 0 ? null : N - 1 - last, onClick: () => {} };
  });
  const order = seq.map((_, j) => { const result = ({ W: 'win', L: 'loss', A: 'ahead', B: 'behind' })[res[j]] ?? null; return { result, resultLabel: resultLabel(result), when: `${N - j} matches ago` }; });
  const rows = d.maps.map(([name, n, w, l], i) => ({
    label: name, image: mapArt(name), n, rate: w + l ? w / (w + l) : null,
    share: seq.filter((x) => x === i).length / Math.max(1, N), recentShare: seq.slice(-recentN).filter((x) => x === i).length / Math.max(1, recentN),
    ticks: new Set(seq.map((x, j) => (x === i ? j : -1)).filter((j) => j >= 0)), onClick: () => {},
  })).sort((x, y) => y.recentShare - x.recentShare || y.n - x.n);
  const c = card(`${d.who || 'Someone'}'s maps`, `${total} matches · ${d.range}`, mapMosaic(tiles));
  if (N > 1) c.append(rotation(rows, order, { days: [], recent: recentN }));
  c.classList.add('span-12');
  const grid = el('div', 'rp-grid');
  grid.append(c);
  return [grid];
}

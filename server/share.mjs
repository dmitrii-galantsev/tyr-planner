// Link previews for shared replay stats (/hq/b/r-<code>) and shared matches (/hq/b/m-<code>): the page with
// its og: tags (title, description, card image) that opens the shared view in the planner, and the 1200x630
// card. The snapshot is in the code itself (site/share-code.js), so nothing is stored here.
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { W, H, C, F, img, spaced, fit, footer } from './card.mjs';

const WIN = [0x33, 0x8c, 0xed], LOSS = [0xeb, 0x62, 0x63], MID = [0x5c, 0x64, 0x79];
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgb = (c) => `rgb(${c.join(',')})`;
// win rates: red below 50%, grey at 50%, blue above (the same scale as the Replays view)
const rateRGB = (r, mid = MID) => (r == null ? mid : r >= 0.5 ? mix(mid, WIN, Math.min(1, (r - 0.5) * 2.5)) : mix(mid, LOSS, Math.min(1, (0.5 - r) * 2.5)));
const rateText = (r) => rgb(rateRGB(r, [0xc3, 0xc9, 0xe0]));
const pct = (x) => (x == null || !Number.isFinite(x) ? '–' : `${Math.round(x * 100)}%`);
const rate = ([, w, l]) => (w + l ? w / (w + l) : null);
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const slug = (name) => String(name ?? '').toLowerCase().trim().replace(/\s+/g, '-');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clean = (s, n = 40) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n);
const dateText = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const RESULT = { win: ['VICTORY', WIN], loss: ['DEFEAT', LOSS], ahead: ['LEFT AHEAD', WIN], behind: ['LEFT BEHIND', LOSS] };
const END = { eliminated: 'Team wiped out', captured: 'Base captured', time: 'Time ran out' };

// art behind everything: a map's lobby art, darkened from the left so text reads
async function backdrop(ctx, site, map, shade = 0.82) {
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);
  const art = map && await img(path.join(site.siteDir, 'images/maps', `${slug(map)}.webp`));
  if (art) {
    const s = Math.max(W / art.width, H / art.height);
    ctx.drawImage(art, (W - art.width * s) / 2, (H - art.height * s) / 2, art.width * s, art.height * s);
  }
  const g = ctx.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, `rgba(19,24,32,${shade})`);
  g.addColorStop(0.6, `rgba(19,24,32,${shade - 0.12})`);
  g.addColorStop(1, `rgba(19,24,32,${shade - 0.3})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function label(ctx, text, x, y, color = C.dim, size = 13) {
  ctx.font = F.mono(700, size);
  ctx.fillStyle = color;
  spaced(ctx, text, x, y, 2.5);
}

// ---------------------------------------------------------------------------
// Stats card
// ---------------------------------------------------------------------------
export async function renderStatsCard(site, d) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  await backdrop(ctx, site, d.maps?.[0]?.[0]);
  const [n, w, l] = d.all;
  const wr = w + l ? w / (w + l) : null;

  // who and what
  label(ctx, `REPLAY STATS  ·  ${clean(d.range, 30).toUpperCase()}`, 56, 62, C.cyan);
  ctx.font = F.cond(700, 84);
  ctx.fillStyle = C.fg;
  ctx.fillText(fit(ctx, clean(d.who, 24) || 'Player', 700), 52, 140);
  ctx.font = F.mono(500, 20);
  ctx.fillStyle = C.fg2;
  ctx.fillText(`${n} matches  ·  ${dateText(d.from)}${dateText(d.to) !== dateText(d.from) ? ` – ${dateText(d.to)}` : ''}`, 56, 178);

  // win rate ring
  const cx = 150, cy = 315, r = 88;
  ctx.lineWidth = 18;
  ctx.strokeStyle = 'rgba(255,255,255,0.09)';
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  if (wr != null) {
    ctx.strokeStyle = rgb(rateRGB(wr));
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + wr * Math.PI * 2); ctx.stroke();
    ctx.lineCap = 'butt';
  }
  ctx.textAlign = 'center';
  ctx.font = F.cond(700, 64);
  ctx.fillStyle = C.fg;
  ctx.fillText(pct(wr), cx, cy + 18);
  ctx.font = F.mono(500, 18);
  ctx.fillStyle = C.dim;
  ctx.fillText(`${w}–${l}`, cx, cy + 46);
  ctx.textAlign = 'left';

  // numbers
  const [kills, deaths] = d.kd;
  const kd = deaths ? kills / deaths : kills;
  const tiles = [
    ['K/D', kd.toFixed(2), `${kills} K · ${deaths} D`, rgb(rateRGB(1 / (1 + Math.exp(-Math.log(Math.max(kd, 0.01)) * 1.2)), [0xe8, 0xee, 0xff]))],
    d.dmg ? ['DMG / MATCH', Math.round(d.dmg[0]).toLocaleString('en-US'), `${d.dmg[3].toLocaleString('en-US')} best`, C.fg] : ['KILLS / MATCH', (kills / Math.max(1, n)).toFixed(2), '', C.fg],
    ['SURVIVED', pct(d.surv[1] ? d.surv[0] / d.surv[1] : null), `${d.surv[0]}/${d.surv[1]}`, rateText(d.surv[1] ? d.surv[0] / d.surv[1] : null)],
    d.dmg ? ['ASSIST / MATCH', Math.round(d.dmg[1]).toLocaleString('en-US'), `${d.dmg[2]} full games`, C.fg] : ['BEST', d.best ? `${d.best[0]} kills` : '–', d.best?.[1] ?? '', C.fg],
    ['PARTY WR', pct(rate(d.party)), `${d.party[0]} matches`, rateText(rate(d.party))],
    ['SOLO WR', pct(rate(d.solo)), `${d.solo[0]} matches`, rateText(rate(d.solo))],
  ];
  tiles.forEach(([k, v, sub, color], i) => {
    ctx.font = F.mono(700, 12);
    const x = 290 + (i % 3) * 152, y = 250 + Math.floor(i / 3) * 104;
    label(ctx, k, x, y, C.dim, 12);
    ctx.font = F.cond(700, 42);
    ctx.fillStyle = color;
    ctx.fillText(fit(ctx, v, 140), x, y + 44);
    ctx.font = F.mono(500, 14);
    ctx.fillStyle = C.faint;
    ctx.fillText(fit(ctx, sub, 140), x, y + 68);
  });

  // recent form: one bar per match, newest on the right
  const form = String(d.form ?? '');
  label(ctx, `LAST ${form.length}`, 56, 466, C.dim, 12);
  const fw = Math.min(26, (W - 112) / Math.max(1, form.length) - 3);
  [...form].forEach((ch, i) => {
    const x = 56 + i * (fw + 3);
    const c = ch === 'W' ? WIN : ch === 'L' ? LOSS : ch === 'A' ? WIN : ch === 'B' ? LOSS : MID;
    ctx.fillStyle = ch === 'A' || ch === 'B' ? `rgba(${c.join(',')},0.45)` : rgb(c);
    ctx.fillRect(x, 478, fw, 40);
  });

  // top tanks, with their art
  const tanks = (d.tanks ?? []).slice(0, 4);
  for (let i = 0; i < tanks.length; i++) {
    const [id, tn, tw, tl] = tanks[i];
    const v = site.idx.vehicleById.get(id);
    const x = 760 + (i % 2) * 210, y = 60 + Math.floor(i / 2) * 140;
    ctx.fillStyle = 'rgba(17,22,32,0.6)';
    ctx.fillRect(x, y, 196, 126);
    const art = v && await img(path.join(site.siteDir, 'images/vehicles', `${id}-s.webp`));
    if (art) ctx.drawImage(art, x + 8, y + 4, 180, 90);
    ctx.font = F.sans(600, 17);
    ctx.fillStyle = C.fg;
    ctx.fillText(fit(ctx, v?.name ?? id, 110), x + 12, y + 112);
    ctx.textAlign = 'right';
    ctx.font = F.cond(700, 26);
    ctx.fillStyle = rateText(tw + tl ? tw / (tw + tl) : null);
    ctx.fillText(pct(tw + tl ? tw / (tw + tl) : null), x + 186, y + 112);
    ctx.font = F.mono(500, 13);
    ctx.fillStyle = C.faint;
    ctx.fillText(`${tn}`, x + 186, y + 22);
    ctx.textAlign = 'left';
  }
  // maps: a strip sized by how often each came up
  const maps = (d.maps ?? []).slice(0, 6);
  const total = maps.reduce((s, m) => s + m[1], 0) || 1;
  let mx = 760;
  label(ctx, 'MAPS', 760, 364, C.dim, 12);
  for (const [name, mn, mw, ml] of maps) {
    const ww = Math.max(28, (mn / total) * 406);
    const art = await img(path.join(site.siteDir, 'images/maps', `${slug(name)}.webp`));
    ctx.save();
    ctx.beginPath(); ctx.rect(mx, 374, ww - 3, 70); ctx.clip();
    if (art) { const s = Math.max(ww / art.width, 70 / art.height); ctx.drawImage(art, mx + (ww - art.width * s) / 2, 374 + (70 - art.height * s) / 2, art.width * s, art.height * s); }
    ctx.fillStyle = 'rgba(11,16,24,0.45)'; ctx.fillRect(mx, 374, ww, 70);
    ctx.restore();
    ctx.fillStyle = rgb(rateRGB(mw + ml ? mw / (mw + ml) : null));
    ctx.fillRect(mx, 440, ww - 3, 4);
    if (ww > 54) {
      ctx.font = F.cond(700, 22); ctx.fillStyle = C.fg; ctx.fillText(pct(mn / total), mx + 6, 400);
      ctx.font = F.sans(600, 12); ctx.fillStyle = C.fg2; ctx.fillText(fit(ctx, name, ww - 12), mx + 6, 418);
    }
    mx += ww;
  }
  footer(ctx, 'REPLAY STATS');
  return canvas.encode('png');
}

// ---------------------------------------------------------------------------
// Match card
// ---------------------------------------------------------------------------
const ALLY = '#0ef6c8', ENEMY = '#f8662f', ME = '#ffd400';
const END_SIDE = (cond, out) => ({ eliminated: out === 'win' ? 'ENEMY TEAM DESTROYED' : 'YOUR TEAM DESTROYED', captured: out === 'win' ? 'ENEMY BASE CAPTURED' : 'YOUR BASE CAPTURED', time: 'TIME RAN OUT' })[cond] ?? 'MATCH OVER';

// Laid out like the game's own scoreboard: team kills at the sides, the result in the middle, then your team
// on the left and the enemy mirrored on the right, each sorted by contribution (damage + spotting assist).
export async function renderMatchCard(site, d) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  await backdrop(ctx, site, d.map, 0.86);
  const players = (d.p ?? []).map(([name, team, tank, isMe, party, died, killer, score]) => ({ name: clean(name, 32), team, tank, me: !!isMe, party, died, killer, score }));
  const mine = players.find((p) => p.me)?.team ?? players[0]?.team;
  // the card is public: it names only the sharer and their party, the rest blurred, even when the link
  // carries their names (the page shows those)
  const myParty = players.find((p) => p.me)?.party;
  for (const p of players) p.shown = !!p.name && (p.me || (myParty && p.party === myParty));
  // parties of two or more: yours A, then B, C… in the order they appear, as on the page, each in its colour
  const sizes = new Map();
  for (const p of players) if (p.party) sizes.set(p.party, (sizes.get(p.party) ?? 0) + 1);
  const letters = new Map();
  for (const p of [...players.filter((q) => q.me), ...players]) if (p.party && sizes.get(p.party) > 1 && !letters.has(p.party)) letters.set(p.party, letters.size);
  const colors = site.shareCode.PARTY_COLORS ?? ['#b18cff'];
  for (const p of players) if (letters.has(p.party)) { const i = letters.get(p.party); p.letter = String.fromCharCode(65 + i); p.partyColor = colors[i % colors.length]; }
  const killsOf = (team) => players.filter((p) => p.team === team).reduce((s, p) => s + (p.score ? p.score[3] : players.filter((q) => q.killer >= 0 && d.p[q.killer]?.[0] === p.name).length), 0);
  const enemy = players.find((p) => p.team !== mine)?.team;

  // header
  label(ctx, clean(d.map, 20).toUpperCase(), 48, 52, C.dim, 15);
  label(ctx, mmss(d.end?.[1] ?? d.len), W - 48 - 64, 52, C.dim, 15);
  ctx.font = F.cond(700, 92);
  ctx.fillStyle = ALLY; ctx.fillText(String(killsOf(mine)), 44, 136);
  ctx.textAlign = 'right'; ctx.fillStyle = ENEMY; ctx.fillText(String(killsOf(enemy)), W - 44, 136); ctx.textAlign = 'left';
  const [word] = RESULT[d.out] ?? ['MATCH'];
  const how = d.end ? END_SIDE(d.end[0], d.out) : d.out === 'ahead' || d.out === 'behind' ? 'LEFT BEFORE THE END' : 'RECORDING STOPPED';
  ctx.font = F.mono(700, 16);
  const hw = [...how].reduce((w, ch) => w + ctx.measureText(ch).width + 3, -3);
  ctx.fillStyle = d.out === 'loss' || d.out === 'behind' ? ENEMY : ALLY;
  spaced(ctx, how, (W - hw) / 2, 48, 3);
  ctx.font = F.cond(700, 96);
  ctx.textAlign = 'center'; ctx.fillStyle = C.paper; ctx.fillText(word, W / 2, 132); ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(48, 158, W - 96, 1);

  // the teams
  const contribution = (p) => (p.score ? p.score[0] + p.score[1] : -1);
  const fmtN = (v) => (v ? v.toLocaleString('en-US') : '–');
  const rowH = 50, top = 196, colW = 548;
  const sides = [players.filter((p) => p.team === mine), players.filter((p) => p.team !== mine)];
  for (let side = 0; side < 2; side++) {
    const enemySide = side === 1, x0 = enemySide ? W - 40 - colW : 40, accent = enemySide ? ENEMY : ALLY;
    label(ctx, enemySide ? 'ENEMY TEAM' : 'ALLY TEAM', enemySide ? x0 + colW - 110 : x0, top - 12, accent, 13);
    const list = sides[side].sort((a, b) => contribution(b) - contribution(a));
    for (let i = 0; i < Math.min(8, list.length); i++) {
      const p = list[i], y = top + i * rowH;
      ctx.globalAlpha = p.died !== -1 ? 0.6 : 1;
      const g = ctx.createLinearGradient(enemySide ? x0 + colW : x0, 0, enemySide ? x0 : x0 + colW, 0);
      g.addColorStop(0, p.me ? 'rgba(70,66,36,0.95)' : 'rgba(48,57,80,0.92)');
      g.addColorStop(1, p.me ? 'rgba(48,46,32,0.85)' : 'rgba(32,39,56,0.85)');
      ctx.fillStyle = g; ctx.fillRect(x0, y, colW, rowH - 6);
      ctx.fillStyle = p.me ? ME : accent; ctx.fillRect(enemySide ? x0 + colW - 6 : x0, y, 6, rowH - 6);
      if (p.partyColor) { ctx.fillStyle = p.partyColor; ctx.fillRect(enemySide ? x0 + colW - 14 : x0 + 6, y, 8, rowH - 6); }
      const art = p.tank && await img(path.join(site.siteDir, 'images/vehicles', `${p.tank}-s.webp`));
      const ax = enemySide ? x0 + colW - 6 - 96 : x0 + 6;
      if (art) {
        ctx.save(); ctx.beginPath(); ctx.rect(ax, y, 96, rowH - 6); ctx.clip();
        if (enemySide) { ctx.translate(ax + 96, 0); ctx.scale(-1, 1); ctx.drawImage(art, -4, y - 6, 104, 52); } else ctx.drawImage(art, ax - 4, y - 6, 104, 52);
        ctx.restore();
      }
      // name, then damage + spotting, blocked, kills (mirrored for the enemy)
      ctx.font = F.sans(p.me ? 700 : 600, 17);
      ctx.fillStyle = p.me ? ME : C.fg;
      let nameX = enemySide ? ax - 12 : ax + 108;
      if (p.letter) { // the party badge, then the name
        const bx = enemySide ? nameX - 22 : nameX;
        ctx.fillStyle = p.partyColor; ctx.beginPath(); ctx.roundRect(bx, y + 11, 22, 22, 4); ctx.fill();
        ctx.font = F.mono(800, 14); ctx.fillStyle = '#10131c'; ctx.textAlign = 'center'; ctx.fillText(p.letter, bx + 11, y + 27);
        nameX += enemySide ? -30 : 30;
        ctx.font = F.sans(p.me ? 700 : 600, 17); ctx.fillStyle = p.me ? ME : C.fg;
      }
      ctx.textAlign = enemySide ? 'right' : 'left';
      const room = p.letter ? 138 : 168;
      if (p.shown) ctx.fillText(fit(ctx, p.name, room), nameX, y + 28);
      else if (!p.name) { // not in the link at all: the tank stands in for the name
        ctx.font = F.sans(600, 17); ctx.fillStyle = C.dim;
        ctx.fillText(fit(ctx, site.idx.vehicleById.get(p.tank)?.name ?? 'Player', room), nameX, y + 28);
      } else { // a name the sharer left out of the link: a blurred stand-in
        ctx.font = F.sans(600, 17);
        const w = Math.min(room, 60 + ((i * 37 + side * 19) % 70));
        ctx.save(); ctx.filter = 'blur(6px)'; ctx.fillStyle = 'rgba(200,208,230,0.55)';
        ctx.fillRect(enemySide ? nameX - w : nameX, y + 14, w, 16); ctx.restore();
      }
      const cols = enemySide ? [x0 + 26, x0 + 88, x0 + 200] : [x0 + colW - 26, x0 + colW - 88, x0 + colW - 200];
      const [kx, bx, dx] = cols;
      ctx.textAlign = 'center';
      if (p.score) {
        const [dmg, spot, blocked, kills] = p.score;
        ctx.font = F.cond(700, 22); ctx.fillStyle = p.me ? ME : C.fg; ctx.fillText(`${fmtN(dmg)}`, dx - 30, y + 30);
        ctx.font = F.mono(500, 14); ctx.fillStyle = C.dim; ctx.fillText(`+ ${fmtN(spot)}`, dx + 34, y + 29);
        ctx.font = F.cond(700, 22); ctx.fillStyle = blocked ? C.fg : C.faint; ctx.fillText(fmtN(blocked), bx, y + 30);
        ctx.fillStyle = kills ? (p.me ? ME : C.fg) : C.faint; ctx.fillText(fmtN(kills), kx, y + 30);
      } else if (p.died !== -1) {
        ctx.font = F.mono(500, 14); ctx.fillStyle = C.faint; ctx.fillText(p.died >= 0 ? `out ${mmss(p.died)}` : 'out', dx, y + 29);
      }
      ctx.textAlign = 'left';
      ctx.globalAlpha = 1;
    }
  }
  footer(ctx, 'MATCH');
  return canvas.encode('png');
}

// ---------------------------------------------------------------------------
// Map frequency card: a mosaic of map art sized by share, then when each map came up
// ---------------------------------------------------------------------------
export async function renderMapsCard(site, d) {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const total = d.maps.reduce((s, m) => s + m[1], 0) || 1;
  label(ctx, `MAPS  ·  ${clean(d.range, 30).toUpperCase()}`, 48, 52, C.cyan);
  ctx.font = F.cond(700, 54); ctx.fillStyle = C.fg;
  ctx.fillText(`${clean(d.who) || 'Player'}'s maps`, 44, 108);
  ctx.font = F.mono(500, 18); ctx.fillStyle = C.dim; ctx.textAlign = 'right';
  ctx.fillText(`${total} matches`, W - 48, 104); ctx.textAlign = 'left';
  // the mosaic
  const X = 40, Y = 130, MW = W - 80, MH = 330;
  const floor = Math.max(...d.maps.map((m) => m[1])) * 0.45;
  const tiles = site.treemap.squarify(d.maps.map((m) => ({ m, value: Math.max(m[1], floor) })), 0, 0, MW, MH);
  for (const { m: [name, n, w, l], x, y, w: tw, h: th } of tiles) {
    const tx = X + x + 2, ty = Y + y + 2, ww = tw - 4, hh = th - 4;
    const art = await img(path.join(site.siteDir, 'images/maps', `${slug(name)}.webp`));
    ctx.save(); ctx.beginPath(); ctx.rect(tx, ty, ww, hh); ctx.clip();
    if (art) { const s = Math.max(ww / art.width, hh / art.height); ctx.drawImage(art, tx + (ww - art.width * s) / 2, ty + (hh - art.height * s) / 2, art.width * s, art.height * s); }
    const g = ctx.createLinearGradient(0, ty, 0, ty + hh); g.addColorStop(0, 'rgba(11,16,24,0.75)'); g.addColorStop(0.5, 'rgba(11,16,24,0.15)'); g.addColorStop(1, 'rgba(11,16,24,0.8)');
    ctx.fillStyle = g; ctx.fillRect(tx, ty, ww, hh);
    ctx.restore();
    const r = w + l ? w / (w + l) : null;
    ctx.fillStyle = rgb(rateRGB(r)); ctx.fillRect(tx, ty + hh - 5, ww, 5);
    const big = ww * hh > 30000;
    ctx.font = F.cond(700, big ? 52 : 30); ctx.fillStyle = C.fg; ctx.fillText(pct(n / total), tx + 12, ty + (big ? 54 : 34));
    ctx.font = F.sans(600, big ? 18 : 14); ctx.fillStyle = C.fg2; ctx.fillText(fit(ctx, name, ww - 24), tx + 14, ty + (big ? 80 : 54));
    if (hh > 90) { ctx.font = F.mono(600, 14); ctx.fillStyle = rateText(r); ctx.fillText(`${pct(r)} won · ${n}`, tx + 14, ty + hh - 18); }
  }
  // when each came up: one bar per match, coloured by map order of the legend, latest on the right
  const seq = d.seq ?? [];
  if (seq.length) {
    label(ctx, `LAST ${seq.length} MATCHES, BY MAP`, 48, 494, C.dim, 12);
    const palette = ['#338ced', '#d28e05', '#e24d8b', '#1aa894', '#9b7be8', '#c3c9e0', '#eb6263', '#5c6479'];
    const bw = Math.min(18, (W - 96) / seq.length - 2);
    seq.forEach((mi, j) => { ctx.fillStyle = palette[mi % palette.length]; ctx.fillRect(48 + j * (bw + 2), 506, bw, 40); });
    let lx = 48;
    ctx.font = F.sans(600, 13);
    d.maps.slice(0, 8).forEach(([name], i) => { ctx.fillStyle = palette[i]; ctx.fillRect(lx, 562, 12, 12); ctx.fillStyle = C.fg2; ctx.fillText(name, lx + 18, 573); lx += 30 + ctx.measureText(name).width; });
  }
  footer(ctx, 'MAPS');
  return canvas.encode('png');
}

// ---------------------------------------------------------------------------
// The share page: og: tags for the preview, then on to the planner's shared view
// ---------------------------------------------------------------------------
export function sharePage({ publicBase, cacheKey, site, appPage }, code, kind, d) {
  const shareUrl = `${publicBase}b/${code}`;
  const image = `${publicBase}og/${code}.png?v=${encodeURIComponent(cacheKey)}`;
  let title, desc, alt;
  if (kind === 'r') {
    const [n, w, l] = d.all;
    const top = d.tanks?.[0];
    title = `${clean(d.who) || 'Player'}: ${pct(w + l ? w / (w + l) : null)} won over ${n} matches`;
    desc = [`${clean(d.range, 30)}`, `K/D ${(d.kd[1] ? d.kd[0] / d.kd[1] : d.kd[0]).toFixed(2)}`, d.dmg ? `${Math.round(d.dmg[0]).toLocaleString('en-US')} damage a match` : null, top ? `most played: ${site?.idx.vehicleById.get(top[0])?.name ?? top[0]} (${top[1]} matches)` : null].filter(Boolean).join(' · ');
    alt = 'Replay stats: win rate, recent results, tanks and maps';
  } else if (kind === 'f') {
    const total = d.maps.reduce((s, m) => s + m[1], 0) || 1;
    title = `${clean(d.who) || 'Player'}'s maps: ${d.maps.slice(0, 3).map(([name, n]) => `${name} ${pct(n / total)}`).join(', ')}`;
    desc = `${clean(d.range, 30)} · ${total} matches over ${d.maps.length} maps`;
    alt = 'How often each map came up';
  } else {
    const [word] = RESULT[d.out] ?? ['Match'];
    const me = (d.p ?? []).find((p) => p[3]);
    title = `${word[0]}${word.slice(1).toLowerCase()} on ${clean(d.map, 20)}`;
    desc = [d.end ? `${END[d.end[0]] ?? 'Ended'} at ${mmss(d.end[1] ?? d.len)}` : `${mmss(d.len)} recorded`, me?.[7] ? `${clean(me[0])}: ${me[7][0].toLocaleString('en-US')} damage, ${me[7][3]} kill${me[7][3] === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
    alt = 'A Tyr match: result, both teams and their scores';
  }
  return appPage(title, `<meta name="theme-color" content="${kind === 'm' && d.out === 'win' ? '#338ced' : kind === 'm' && d.out === 'loss' ? '#eb6263' : '#99f8ff'}">
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Popi Tyr">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(shareUrl)}">
<meta property="og:image" content="${esc(image)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${W}">
<meta property="og:image:height" content="${H}">
<meta property="og:image:alt" content="${esc(alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(image)}">
<link rel="canonical" href="${esc(shareUrl)}">`);
}

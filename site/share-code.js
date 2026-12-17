// Share codes for replay stats, a single match and map frequency, carried in the link itself
// (/hq/b/r<code>, m<code>, f<code>), so nothing is stored anywhere. The snapshot is bit-packed (pack.js):
// names of maps and tanks are a few bits, numbers take the bits they need. Links from before (r-<code>,
// deflated JSON) still open. The same module runs in the page and in the link-preview server.
import { BitWriter, BitReader, writerToB64, fromB64 as unpackB64 } from './pack.js';
import { VEHICLES } from './sharing.js';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export const SHARE_RE = /^[rmf](?:-[\w-]{8,4000}|[CD][\w-]{3,3000})$/; // r: stats, m: a match, f: map frequency
export const SHARE_VERSION = 1;
// Party A, B, C, D… in a match: the same colours on the page and on the card.
export const PARTY_COLORS = ['#b18cff', '#4cc3ff', '#9be15d', '#ff7ac6', '#ffb347', '#7ee0d2'];
const PACKED = 2; // the first 6 bits of a packed code: shows as "C", never "-"
const PACKED_M3 = 3; // match links since Dec 4 2026: "D"

// Append-only lists: links store positions in them. Text not in a list is written out instead.
const MAPS = ['Divide', 'Fields', 'Wind Valley', 'Ravine', 'Scorch', 'Core', 'Expanse'];
const MODES = ['Standard'];
const OUTCOMES = [null, 'win', 'loss', 'ahead', 'behind'];
const ENDS = ['eliminated', 'captured', 'time'];
const CLASSES = ['light', 'medium', 'heavy'];
const TANKS = ['', ...VEHICLES];
const RESULTS = 'WLABN';

const t3 = { put: (w, t) => t.forEach((x) => w.u(x)), get: (r) => [r.u(), r.u(), r.u()] };
const resultsPut = (w, s) => { w.u(s.length); for (const c of s) w.bits(Math.max(0, RESULTS.indexOf(c)), 3); };
const resultsGet = (r) => { let s = ''; for (let i = r.u(); i > 0; i--) s += RESULTS[r.bits(3)] ?? 'N'; return s; };
const secs = { put: (w, ms) => { w.bit(ms != null); if (ms != null) w.bits(Math.floor(ms / 1000), 32); }, get: (r) => (r.bit() ? r.bits(32) * 1000 : undefined) };

// a number as its bit length (4 bits) and the bits after its leading 1: 0 is 4 bits, 1,000 is 13
const nput = (w, v) => { v = Math.max(0, Math.round(Number(v) || 0)); const n = v ? Math.floor(Math.log2(v)) + 1 : 0; w.bits(Math.min(n, 15), 4); if (n > 1) w.bits(v - 2 ** (n - 1), n - 1); };
const nget = (r) => { const n = r.bits(4); return n === 0 ? 0 : n === 1 ? 1 : 2 ** (n - 1) + r.bits(n - 1); };

// Match links, version 3: players grouped by team, what the link leaves out flagged once instead of per
// player, tanks in 5 bits, numbers as their bit length and bits.
const MATCH3 = {
  put(w, d) {
    w.mark = 'map, mode'; w.str(d.map, MAPS); w.str(d.mode, MODES);
    w.mark = 'date'; secs.put(w, d.at);
    w.mark = 'result, length, end'; nput(w, d.len); w.bits(Math.max(0, OUTCOMES.indexOf(d.out ?? null)), 3);
    w.bit(d.end); if (d.end) { w.bits(Math.max(0, ENDS.indexOf(d.end[0])), 2); nput(w, d.end[1]); }
    const p = d.p;
    w.mark = 'flags, teams, you';
    const has = { names: p.some((x) => x[0]), kills: p.some((x) => x[6] >= 0), keys: p.some((x) => x[8]), clans: p.some((x) => x[9]), health: d.teams.some((t) => t[2].length) };
    for (const k of ['names', 'kills', 'keys', 'clans', 'health']) w.bit(has[k]);
    const teams = [...new Set([...d.teams.map((t) => t[0]), ...p.map((x) => x[1])])];
    w.u(teams.length, 1);
    for (const team of teams) w.u(team, 1).u(p.filter((x) => x[1] === team).length, 2);
    const order = teams.flatMap((team) => p.map((x, i) => [x, i]).filter(([x]) => x[1] === team));
    const pos = new Map(order.map(([, i], j) => [i, j]));
    const meAt = order.findIndex(([x]) => x[3]);
    w.bit(meAt >= 0); if (meAt >= 0) w.bits(meAt, 5);
    for (const [[name, , tank, , party, died, killer, score, keystone, clan]] of order) {
      w.mark = 'names'; if (has.names) { w.bit(name); if (name) w.str(name); }
      w.mark = 'tanks'; const t = TANKS.indexOf(tank || '');
      if (t >= 0 && t < 31) w.bits(t, 5); else w.bits(31, 5).str(tank);
      w.mark = 'parties'; w.u(party, 2);
      w.mark = 'alive or out'; w.bit(died !== -1);
      w.mark = 'killers'; if (has.kills) { w.bit(killer >= 0); if (killer >= 0) w.bits(pos.get(killer), 5); }
      w.mark = 'damage'; w.bit(score); if (score) nput(w, score[0]);
      w.mark = 'assist'; if (score) nput(w, score[1]);
      w.mark = 'blocked'; if (score) nput(w, score[2]);
      w.mark = 'kills'; if (score) nput(w, score[3]);
      w.mark = 'keystones'; if (has.keys) {
        const own = keystone && tank && String(keystone).match(new RegExp(`^${tank}-talent(\\d{3})$`));
        if (own && +own[1] < 63) w.bits(+own[1] + 1, 6); else if (keystone) w.bits(63, 6).str(keystone); else w.bits(0, 6);
      }
      w.mark = 'clans'; if (has.clans) { w.bit(clan); if (clan) w.str(clan); }
    }
    w.mark = 'health graph'; if (has.health) for (const [team, max, hp] of d.teams) {
      w.u(team, 1); w.u(max, 6); w.u(hp.length);
      let t = 0;
      for (const [s, h] of hp) { w.u(Math.max(0, s - t), 3); t = Math.max(t, s); w.bits(max ? Math.min(127, Math.max(0, Math.round((h / max) * 127))) : 0, 7); }
    }
  },
  get(r) {
    const d = { map: r.str(MAPS), mode: r.str(MODES), at: secs.get(r), len: nget(r), out: OUTCOMES[r.bits(3)] ?? null };
    d.end = r.bit() ? [ENDS[r.bits(2)] ?? 'time', nget(r)] : null;
    const has = {}; for (const k of ['names', 'kills', 'keys', 'clans', 'health']) has[k] = r.bit();
    const teams = Array.from({ length: r.u(1) }, () => [r.u(1), r.u(2)]);
    const meAt = r.bit() ? r.bits(5) : -1;
    d.p = [];
    for (const [team, n] of teams) for (let i = 0; i < n; i++) {
      const name = has.names && r.bit() ? r.str() : '';
      const ti = r.bits(5), tank = (ti === 31 ? r.str() : TANKS[ti]) || 0;
      const party = r.u(2), died = r.bit() ? -2 : -1;
      const killer = has.kills && r.bit() ? r.bits(5) : -1;
      const score = r.bit() ? [nget(r), nget(r), nget(r), nget(r)] : 0;
      let keystone = 0;
      if (has.keys) { const k = r.bits(6); keystone = k === 63 ? r.str() : k ? `${tank}-talent${String(k - 1).padStart(3, '0')}` : 0; }
      const clan = has.clans && r.bit() ? r.str() : 0;
      d.p.push([name, team, tank, d.p.length === meAt ? 1 : 0, party, died, killer, score, keystone, clan, 0, 0]);
    }
    d.teams = has.health ? teams.map(() => {
      const team = r.u(1), max = r.u(6);
      let t = 0;
      return [team, max, Array.from({ length: r.u() }, () => { t += r.u(3); return [t, Math.round((r.bits(7) / 127) * max)]; })];
    }) : teams.map(([team]) => [team, 0, []]);
    return d;
  },
};

const PACK = {
  r: {
    put(w, d) {
      w.str(d.who); w.str(d.range); secs.put(w, d.from); w.u(Math.max(0, Math.round(((d.to ?? d.from ?? 0) - (d.from ?? 0)) / 1000)), 8);
      t3.put(w, d.all); w.u(d.kd[0]); w.u(d.kd[1]); w.u(d.surv[0]); w.u(d.surv[1]);
      w.bit(d.dmg); if (d.dmg) d.dmg.forEach((x) => w.u(x, 6));
      resultsPut(w, d.form);
      w.u(d.tanks.length); for (const [id, ...n] of d.tanks) { w.str(id, TANKS); n.forEach((x) => w.u(x)); }
      w.u(d.maps.length); for (const [name, ...n] of d.maps) { w.str(name, MAPS); t3.put(w, n); }
      w.u(d.cls.length); for (const [id, ...n] of d.cls) { w.str(id, CLASSES); t3.put(w, n); }
      t3.put(w, d.party); t3.put(w, d.solo); w.u(d.ends.e); w.u(d.ends.c); w.u(d.ends.t);
      w.bit(d.best); if (d.best) { w.u(d.best[0]); w.str(d.best[1], MAPS); }
    },
    get(r) {
      const d = { who: r.str(), range: r.str() };
      d.from = secs.get(r); d.to = d.from == null ? undefined : d.from + r.u(8) * 1000;
      if (d.from == null) r.u(8);
      d.all = t3.get(r); d.kd = [r.u(), r.u()]; d.surv = [r.u(), r.u()];
      d.dmg = r.bit() ? [r.u(6), r.u(6), r.u(6), r.u(6)] : null;
      d.form = resultsGet(r);
      d.tanks = Array.from({ length: r.u() }, () => [r.str(TANKS), r.u(), r.u(), r.u(), r.u(), r.u()]);
      d.maps = Array.from({ length: r.u() }, () => [r.str(MAPS), ...t3.get(r)]);
      d.cls = Array.from({ length: r.u() }, () => [r.str(CLASSES), ...t3.get(r)]);
      d.party = t3.get(r); d.solo = t3.get(r); d.ends = { e: r.u(), c: r.u(), t: r.u() };
      d.best = r.bit() ? [r.u(), r.str(MAPS)] : null;
      return d;
    },
  },
  m: {
    put(w, d) {
      w.str(d.map, MAPS); w.str(d.mode, MODES); secs.put(w, d.at); w.u(d.len, 6); w.bits(Math.max(0, OUTCOMES.indexOf(d.out ?? null)), 3);
      w.bit(d.end); if (d.end) { w.bits(Math.max(0, ENDS.indexOf(d.end[0])), 2); w.u(d.end[1], 6); }
      w.u(d.teams.length, 1);
      for (const [team, max, hp] of d.teams) {
        w.u(team, 1); w.u(max, 6); w.u(hp.length);
        let t = 0;
        for (const [s, h] of hp) { w.u(Math.max(0, s - t), 3); t = Math.max(t, s); w.bits(max ? Math.min(127, Math.max(0, Math.round((h / max) * 127))) : 0, 7); }
      }
      w.u(d.p.length);
      for (const [name, team, tank, isMe, party, died, killer, score, keystone, clan] of d.p) {
        w.str(name ?? ''); w.u(team, 1); w.str(tank || '', TANKS); w.bit(isMe); w.u(party, 2);
        w.bit(died >= 0); if (died >= 0) w.u(died, 5);
        w.u(killer + 1, 3);
        w.bit(score); if (score) { w.u(score[0], 5); w.u(score[1], 5); w.u(score[2], 5); w.u(score[3], 2); }
        const own = keystone && tank && String(keystone).match(new RegExp(`^${tank}-talent(\\d{3})$`));
        if (own && +own[1] < 64) w.bits(1, 2).bits(+own[1], 6);
        else if (keystone) w.bits(2, 2).str(keystone);
        else w.bits(0, 2);
        w.bit(clan); if (clan) w.str(clan);
      }
    },
    get(r) {
      const d = { map: r.str(MAPS), mode: r.str(MODES), at: secs.get(r), len: r.u(6), out: OUTCOMES[r.bits(3)] ?? null };
      d.end = r.bit() ? [ENDS[r.bits(2)] ?? 'time', r.u(6)] : null;
      d.teams = Array.from({ length: r.u(1) }, () => {
        const team = r.u(1), max = r.u(6);
        let t = 0;
        const hp = Array.from({ length: r.u() }, () => { t += r.u(3); return [t, Math.round((r.bits(7) / 127) * max)]; });
        return [team, max, hp];
      });
      d.p = Array.from({ length: r.u() }, () => {
        const name = r.str(), team = r.u(1), tank = r.str(TANKS) || 0, isMe = r.bit() ? 1 : 0, party = r.u(2);
        const died = r.bit() ? r.u(5) : -1, killer = r.u(3) - 1;
        const score = r.bit() ? [r.u(5), r.u(5), r.u(5), r.u(2)] : 0;
        const kind = r.bits(2);
        const keystone = kind === 1 ? `${tank}-talent${String(r.bits(6)).padStart(3, '0')}` : kind === 2 ? r.str() : 0;
        const clan = r.bit() ? r.str() : 0;
        return [name, team, tank, isMe, party, died, killer, score, keystone, clan, 0, 0];
      });
      return d;
    },
  },
  f: {
    put(w, d) {
      w.str(d.who); w.str(d.range);
      w.u(d.maps.length); for (const [name, ...n] of d.maps) { w.str(name, MAPS); t3.put(w, n); }
      w.u(d.seq.length); for (const i of d.seq) w.u(i + 1, 2);
      resultsPut(w, d.res);
    },
    get(r) {
      const d = { who: r.str(), range: r.str() };
      d.maps = Array.from({ length: r.u() }, () => [r.str(MAPS), ...t3.get(r)]);
      d.seq = Array.from({ length: r.u() }, () => r.u(2) - 1);
      d.res = resultsGet(r);
      return d;
    },
  },
};

function fromB64(s) {
  const out = [];
  let buf = 0, bits = 0;
  for (const ch of s) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error('bad share code');
    buf = (buf << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 255); }
  }
  return new Uint8Array(out);
}
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

/** 'r' (stats), 'm' (match) or 'f' (maps) and a snapshot object -> 'r<code>' */
/** Bits each part of a match link takes (for measuring) */
export function matchBits(data) {
  const w = new BitWriter(); w.tally = {}; w.mark = 'version';
  w.bits(PACKED_M3, 6); MATCH3.put(w, data);
  return w.tally;
}

export async function encodeShareData(kind, data) {
  const w = new BitWriter().bits(kind === 'm' ? PACKED_M3 : PACKED, 6);
  (kind === 'm' ? MATCH3 : PACK[kind]).put(w, data);
  return kind + writerToB64(w);
}

/** The format before packing (deflated JSON), kept for tests of old links. */
export async function encodeLegacyShareData(kind, data) {
  const bytes = await pipe(new TextEncoder().encode(JSON.stringify({ ...data, v: SHARE_VERSION })), new CompressionStream('deflate-raw'));
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let s = '';
  for (let i = 0; i < bits.length; i += 6) s += B64[parseInt(bits.slice(i, i + 6).padEnd(6, '0'), 2)];
  return `${kind}-${s}`;
}

/** a share code -> { kind, data }, or null when it is not a valid share code */
export async function decodeShareData(code) {
  if (!SHARE_RE.test(code)) return null;
  try {
    if (code[1] !== '-') {
      const r = new BitReader(unpackB64(code.slice(1)));
      const version = r.bits(6);
      if (version === PACKED_M3 && code[0] === 'm') return { kind: 'm', data: MATCH3.get(r) };
      if (version !== PACKED) return null;
      return { kind: code[0], data: PACK[code[0]].get(r) };
    }
    const raw = await pipe(fromB64(code.slice(2)), new DecompressionStream('deflate-raw'));
    if (raw.length > 64 * 1024) return null;
    const data = JSON.parse(new TextDecoder().decode(raw));
    return data && typeof data === 'object' ? { kind: code[0], data } : null;
  } catch {
    return null;
  }
}

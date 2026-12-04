// What a shared link carries: a compact snapshot of your replay stats (for the range and filters you're
// looking at) or of one match. No raw replay and no history: only what the card and the shared page show.
import { me } from './replay-stats.js';

const RESULT_CHAR = { win: 'W', loss: 'L', ahead: 'A', behind: 'B' };
export const RESULT_OF_CHAR = { W: 'win', L: 'loss', A: 'ahead', B: 'behind', N: null };
const t4 = (t) => [t.n, t.wins, t.losses];

/** list: the matches shown, a: analyze(list), range: what they are ("Last 20 matches", "Dec 2 – Dec 4") */
export function statsSnapshot(list, a, range) {
  const mine = list.map(me).filter(Boolean);
  const scored = mine.map((p) => p.score).filter(Boolean);
  const times = list.map((m) => new Date(m.startedAt).getTime()).sort((x, y) => x - y);
  const ends = { e: 0, c: 0, t: 0 };
  for (const m of list) if (m.end?.condition) ends[m.end.condition[0]]++;
  const names = new Map();
  for (const p of mine) names.set(p.name, (names.get(p.name) ?? 0) + 1);
  return {
    who: [...names].sort((x, y) => y[1] - x[1])[0]?.[0] ?? '',
    range,
    from: times[0], to: times.at(-1),
    all: t4(a.all),
    kd: [a.kills, a.deaths],
    surv: [a.alive, a.known],
    dmg: scored.length ? [Math.round(scored.reduce((s, x) => s + x.damage, 0) / scored.length), Math.round(scored.reduce((s, x) => s + x.spotting, 0) / scored.length), scored.length, Math.max(...scored.map((x) => x.damage))] : null,
    form: a.order.slice(-40).map((o) => RESULT_CHAR[o.result] ?? 'N').join(''),
    tanks: a.byTank.slice(0, 8).map((t) => [t.id, ...t4(t), t.kills, t.deaths]),
    maps: a.byMap.map((t) => [t.label, ...t4(t)]),
    cls: a.byClass.map((t) => [t.id, ...t4(t)]),
    party: t4(a.party), solo: t4(a.solo),
    ends,
    best: a.mostKills?.kills ? [a.mostKills.kills, a.mostKills.match.map] : null,
  };
}

// A match: its teams' health over time (thinned), and per player what the match view shows.
const thin = (pts, max) => (pts.length <= max ? pts : Array.from({ length: max }, (_, i) => pts[Math.round((i * (pts.length - 1)) / (max - 1))]));
// Fewer points, same shape: keep the points the curve can't do without (Ramer–Douglas–Peucker, with time
// and health both scaled to 0..1), within `eps` of the full curve.
function simplify(pts, len, max, eps = 0.012) {
  if (pts.length < 3 || !len || !max) return pts;
  const x = (p) => p[0] / len, y = (p) => p[1] / max;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1, dist = eps;
    const dx = x(pts[b]) - x(pts[a]), dy = y(pts[b]) - y(pts[a]), norm = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (x(pts[i]) - x(pts[a])) - dx * (y(pts[i]) - y(pts[a]))) / norm;
      if (d > dist) { dist = d; far = i; }
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** What a match link includes beyond the scoreboard: off by default, so a link names only your party. */
export const MATCH_SHARE_DEFAULTS = { names: false, clans: false, keystones: false, killers: false, health: false };

/** opts: names (players outside your party), clans, keystones, killers (who killed whom), health (the team health curves) */
export function matchSnapshot(m, opts = {}) {
  const { names, clans, keystones, killers, health } = { ...MATCH_SHARE_DEFAULTS, ...opts };
  const mine = m.players.find((p) => p.me);
  const named = (p) => names || p.me || (mine?.party && p.party === mine.party);
  // players grouped by team, in the order of m.teams (the link stores them that way)
  const rank = (team) => { const i = m.teams.findIndex((t) => t.team === team); return i < 0 ? 99 + team : i; };
  const players = [...m.players].sort((a, b) => rank(a.team) - rank(b.team));
  const index = new Map(players.map((p, i) => [p.name, i]));
  const parties = new Map(); // party ids are long; only "same party or not" matters, so number them
  const partyNo = (id) => (id ? parties.get(id) ?? (parties.set(id, parties.size + 1), parties.size) : 0);
  return {
    map: m.map, mode: m.mode, at: new Date(m.startedAt).getTime(), len: m.seconds, out: m.outcome ?? null,
    end: m.end ? [m.end.condition, m.end.seconds] : null,
    teams: m.teams.map((t) => [t.team, health ? t.maxHealth : 0, !health ? [] : thin(simplify(t.healthOverTime ?? [], m.seconds, t.maxHealth), 48).map(([s, hp]) => [Math.round(s), Math.round(hp)])]),
    p: players.map((p) => [
      named(p) ? p.name : '', p.team, p.tank ?? 0, p.me ? 1 : 0, partyNo(p.party), p.diedAt == null ? -1 : -2, // -2: out, when isn't shared
      killers && p.killedBy != null && index.has(p.killedBy) ? index.get(p.killedBy) : -1,
      p.score ? [p.score.damage, p.score.spotting, p.score.blocked, p.score.kills] : 0,
      (keystones && p.keystone) || 0, (clans && p.clan) || 0, 0, 0, // builds left out: 16 of them would push the link past Discord's 2,000 characters
    ]),
  };
}

/** A shared match back in the shape of a stored match summary, for the match view. */
export function matchFromSnapshot(d) {
  const players = (d.p ?? []).map(([name, team, tank, isMe, party, died, killer, score, keystone, clan, build, exact], i) => ({
    name: name ? String(name) : `hidden-${i}`, hidden: !name, team, tank: tank || null, me: isMe ? true : undefined, party: party ? `p${party}` : null,
    diedAt: died === -1 ? null : died < 0 ? true : died, killer, score: score ? { damage: score[0], spotting: score[1], blocked: score[2], kills: score[3] } : undefined,
    keystone: keystone || null, clan: clan || null, build: build || null, exact: !!exact, components: [],
  }));
  for (const p of players) { p.killedBy = p.killer >= 0 ? players[p.killer]?.name ?? null : null; delete p.killer; }
  return {
    key: `shared-${d.at}`, map: d.map, mode: d.mode, startedAt: new Date(d.at).toISOString(), seconds: d.len, outcome: d.out,
    end: d.end ? { condition: d.end[0], seconds: d.end[1] } : null,
    teams: (d.teams ?? []).map(([team, maxHealth, hp]) => ({ team, maxHealth, health: hp.at(-1)?.[1] ?? maxHealth, healthOverTime: hp })),
    players,
  };
}

/** Map frequency: each map's matches and results, and the order they came up in (latest 60). */
export function mapsSnapshot(list, a, range) {
  const names = a.byMap.map((t) => t.label);
  return {
    who: statsSnapshot(list, a, range).who, range,
    maps: a.byMap.map((t) => [t.label, t.n, t.wins, t.losses]),
    seq: a.order.slice(-60).map((o) => names.indexOf(o.match.map)),
    res: a.order.slice(-60).map((o) => RESULT_CHAR[o.result] ?? 'N').join(''),
  };
}

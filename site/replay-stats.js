// Statistics over match summaries (site/replay-summary.js) for the replay analyzer. Pure: no DOM.
//
// A match is won or lost when a team's health pool ran dry while the replay was recording. The recording stops
// when its owner leaves, so most matches they died in end early; for those the summary says whether their team
// was ahead or behind on health then. On 40 decided matches, the team ahead at half time won 80% of the time,
// at three quarters 90%: "likely" results count when the `likely` option is on.

export const me = (m) => m.players.find((p) => p.me) ?? null;

export function resultOf(m, likely = true) {
  if (m.outcome === 'win' || m.outcome === 'loss') return m.outcome;
  if (likely && m.outcome === 'ahead') return 'win';
  if (likely && m.outcome === 'behind') return 'loss';
  return null;
}

// wins and losses of a group of matches
class Tally {
  constructor(label = '', extra = {}) { Object.assign(this, { label, n: 0, wins: 0, losses: 0, likely: 0 }, extra); }
  add(m, likely) {
    this.n++;
    const r = resultOf(m, likely);
    if (r === 'win') this.wins++;
    else if (r === 'loss') this.losses++;
    if (r && m.outcome !== r) this.likely++;
    return this;
  }
  get decided() { return this.wins + this.losses; }
  get rate() { return this.decided ? this.wins / this.decided : null; }
}

const bump = (map, key, make) => { let v = map.get(key); if (!v) map.set(key, v = make()); return v; };
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// The matches a set of filters keeps: { map, tank, cls, party: 'solo' | 'party' }. `vehicles` maps tank id to its
// catalog entry (for the class). Time ranges are applyRange's.
export function filterMatches(matches, filters = {}, vehicles = new Map()) {
  return matches.filter((m) => {
    const mine = me(m);
    if (filters.map && m.map !== filters.map) return false;
    if (filters.tank && mine?.tank !== filters.tank) return false;
    if (filters.cls && vehicles.get(mine?.tank)?.classId !== filters.cls) return false;
    if (filters.party && (partyOf(m).length > 0) !== (filters.party === 'party')) return false;
    return true;
  });
}

// The recorder's party members in a match (players sharing their party id), not counting themselves.
export function partyOf(m) {
  const mine = me(m);
  if (!mine?.party) return [];
  return m.players.filter((p) => p !== mine && p.party === mine.party);
}

// Parties in a match: party id -> letter, for the ones with two or more players.
export function partyLetters(m) {
  const counts = new Map();
  for (const p of m.players) if (p.party) counts.set(p.party, (counts.get(p.party) ?? 0) + 1);
  const out = new Map();
  let i = 0;
  // your party is A, then the rest in the order they appear
  for (const p of [...m.players.filter((q) => q.me), ...m.players]) if (p.party && counts.get(p.party) > 1 && !out.has(p.party)) out.set(p.party, String.fromCharCode(65 + i++));
  return out;
}

const healthShare = (team, t) => {
  const pts = team.healthOverTime.filter(([tt]) => tt <= t);
  return (pts.at(-1)?.[1] ?? team.maxHealth) / Math.max(1, team.maxHealth);
};

/** Everything the analyzer shows, for the matches given (already filtered). */
export function analyze(matches, { likely = true, vehicles = new Map() } = {}) {
  const all = new Tally('All');
  const byMap = new Map(), byTank = new Map(), byClass = new Map(), byDay = new Map();
  const mates = new Map(), foes = new Map(), victims = new Map(), enemyTanks = new Map();
  const solo = new Tally('Solo'), party = new Tally('In a party');
  const hourWeek = Array.from({ length: 7 }, () => Array(24).fill(0));
  let kills = 0, deaths = 0, seconds = 0, alive = 0, known = 0;
  const facts = {
    firstDead: [0, 0], comeback: [0, 0], survived: [0, 0], leftEarly: [0, 0], multiKill: [0, 0],
    sameTankStack: [0, 0], clanStack: [0, 0], metAgain: [0, 0], exactBuilds: [0, 0], wipedFirst: [0, 0],
  };
  let longest = null, mostKills = null;
  const seenFoes = new Map();
  const order = []; // the matches oldest first, with your result: the time axis for "how lately"
  const comps = new Map(); // 'l-m-h' -> a team's light / medium / heavy mix, for your team and the enemy's
  const mix = (list) => ['light', 'medium', 'heavy'].map((c) => list.filter((p) => vehicles.get(p.tank)?.classId === c).length);

  for (const m of [...matches].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))) {
    const mine = me(m);
    if (!mine) continue;
    all.add(m, likely);
    const r = resultOf(m, likely);
    const at = order.length;
    order.push({ match: m, result: m.outcome ?? null, counted: r });
    for (const side of ['mine', 'enemy']) {
      const list = m.players.filter((p) => (p.team === mine.team) === (side === 'mine'));
      const [l, md, h] = mix(list);
      if (l + md + h !== list.length || !list.length) continue; // a tank we don't know
      const c = bump(comps, `${l}-${md}-${h}`, () => ({ key: `${l}-${md}-${h}`, l, m: md, h, size: list.length, mine: new Tally(), enemy: new Tally(), last: { mine: -1, enemy: -1 } }));
      c[side].add(m, likely);
      c.last[side] = at;
    }
    const v = vehicles.get(mine.tank);
    bump(byMap, m.map, () => new Tally(m.map)).add(m, likely);
    if (mine.tank) bump(byTank, mine.tank, () => new Tally(v?.name ?? mine.tank, { id: mine.tank, kills: 0, deaths: 0 })).add(m, likely);
    if (v?.classId) bump(byClass, v.classId, () => new Tally(v.classLabel ?? v.classId, { id: v.classId })).add(m, likely);
    const day = localDay(m.startedAt);
    bump(byDay, day, () => new Tally(day)).add(m, likely);
    const when = new Date(m.startedAt);
    hourWeek[(when.getDay() + 6) % 7][when.getHours()]++;
    (partyOf(m).length ? party : solo).add(m, likely);
    seconds += m.seconds ?? 0;

    const myKills = m.players.filter((p) => p.killedBy === mine.name);
    kills += myKills.length;
    const tankTally = byTank.get(mine.tank);
    if (tankTally) tankTally.kills += myKills.length;
    if (mine.diedAt != null) { deaths++; if (tankTally) tankTally.deaths++; }
    const decided = m.outcome === 'win' || m.outcome === 'loss';
    if (decided) { known++; if (mine.diedAt == null) alive++; }
    if (!longest || m.seconds > longest.seconds) longest = m;
    if (!mostKills || myKills.length > mostKills.kills) mostKills = { match: m, kills: myKills.length };
    for (const p of myKills) bump(victims, p.name, () => ({ name: p.name, count: 0 })).count++;

    const myParty = new Set(partyOf(m).map((p) => p.name));
    for (const p of m.players) {
      if (p === mine) continue;
      if (p.team === mine.team) {
        const t = bump(mates, p.name, () => new Tally(p.name, { party: 0, clan: p.clan }));
        t.add(m, likely);
        if (myParty.has(p.name)) t.party++;
      } else {
        bump(foes, p.name, () => new Tally(p.name, { clan: p.clan, killedByMe: 0 })).add(m, likely);
        seenFoes.set(p.name, (seenFoes.get(p.name) ?? 0) + 1);
      }
    }
    for (const p of myKills) { const f = foes.get(p.name); if (f) f.killedByMe++; }
    const enemy = m.players.filter((p) => p.team !== mine.team);
    for (const tank of new Set(enemy.map((p) => p.tank).filter(Boolean))) {
      bump(enemyTanks, tank, () => new Tally(vehicles.get(tank)?.name ?? tank, { id: tank, seen: 0 })).add(m, likely);
    }
    for (const p of enemy) if (p.tank) enemyTanks.get(p.tank).seen++;

    // how often things happen
    const team = m.players.filter((p) => p.team === mine.team);
    const firstDeath = (list) => list.filter((p) => p.diedAt != null).sort((a, b) => a.diedAt - b.diedAt)[0];
    if (mine.diedAt != null) { facts.firstDead[1]++; if (firstDeath(team) === mine) facts.firstDead[0]++; }
    const first = firstDeath(m.players);
    if (first && r) { facts.wipedFirst[1]++; if (first.team === mine.team && r === 'win') facts.wipedFirst[0]++; }
    const ours = m.teams.find((t) => t.team === mine.team), theirs = m.teams.find((t) => t.team !== mine.team);
    if (decided && ours && theirs) {
      facts.comeback[1]++;
      if (m.outcome === 'win' && healthShare(ours, m.seconds / 2) < healthShare(theirs, m.seconds / 2)) facts.comeback[0]++;
      facts.survived[1]++;
      if (mine.diedAt == null) facts.survived[0]++;
    }
    facts.leftEarly[1]++;
    if (!decided) facts.leftEarly[0]++;
    facts.multiKill[1]++;
    if (myKills.length >= 2) facts.multiKill[0]++;
    const counts = (list, key) => { const c = new Map(); for (const p of list) if (p[key]) c.set(p[key], (c.get(p[key]) ?? 0) + 1); return Math.max(0, ...c.values()); };
    facts.sameTankStack[1]++;
    if (counts(enemy, 'tank') >= 3) facts.sameTankStack[0]++;
    facts.clanStack[1]++;
    if (counts(enemy, 'clan') >= 3) facts.clanStack[0]++;
    facts.metAgain[1]++;
    if (enemy.some((p) => seenFoes.get(p.name) > 1)) facts.metAgain[0]++;
    for (const p of m.players) if (p.build) { facts.exactBuilds[1]++; if (p.exact) facts.exactBuilds[0]++; }
  }

  const ranked = (map, min = 1) => [...map.values()].filter((t) => t.n >= min).sort((a, b) => b.n - a.n || (b.rate ?? 0) - (a.rate ?? 0));
  const days = [...byDay.values()].sort((a, b) => a.label.localeCompare(b.label));
  return {
    all, kills, deaths, seconds, alive, known,
    kd: deaths ? kills / deaths : kills,
    byMap: ranked(byMap),
    byTank: ranked(byTank),
    byClass: ['light', 'medium', 'heavy'].map((c) => byClass.get(c)).filter(Boolean),
    days,
    hourWeek,
    solo, party,
    mates: ranked(mates, 2),
    partners: [...mates.values()].filter((t) => t.party > 0).sort((a, b) => b.party - a.party || b.n - a.n),
    foes: ranked(foes, 2),
    victims: [...victims.values()].sort((a, b) => b.count - a.count),
    enemyTanks: ranked(enemyTanks),
    facts,
    longest,
    mostKills,
    order,
    comps,
  };
}

// ---------- which matches to analyze: play sessions and ranges ----------
const SESSION_GAP_MS = 30 * 60e3;
const t = (m) => new Date(m.startedAt).getTime();
const byTime = (list) => [...list].sort((a, b) => t(a) - t(b));

/** Play sessions: matches less than 30 minutes apart (start to start, after the last one's length). */
export function sessions(list) {
  const out = [];
  for (const m of byTime(list)) {
    const last = out.at(-1);
    if (last && t(m) - last.end <= SESSION_GAP_MS) { last.keys.push(m.key); last.end = t(m) + (m.seconds ?? 0) * 1000; last.n++; }
    else out.push({ start: t(m), end: t(m) + (m.seconds ?? 0) * 1000, keys: [m.key], n: 1 });
  }
  out.forEach((s, i) => { s.index = i; });
  return out;
}

/**
 * range: { kind: 'all' } | { kind: 'last', n } (latest n matches) | { kind: 'sessions', n } (latest n sessions)
 *   | { kind: 'since', ms } (the last ms milliseconds) | { kind: 'today' } | { kind: 'time', from, to } (ms, inclusive)
 */
export function applyRange(list, range, { now = Date.now(), all = list } = {}) {
  const sorted = byTime(list);
  switch (range?.kind) {
    case 'last': return sorted.slice(-range.n);
    case 'sessions': {
      const keep = new Set(sessions(all).filter((s) => s.keys.some((k) => sorted.some((m) => m.key === k))).slice(-range.n).flatMap((s) => s.keys));
      return sorted.filter((m) => keep.has(m.key));
    }
    case 'since': return sorted.filter((m) => t(m) >= now - range.ms);
    case 'today': { const d = new Date(now); d.setHours(0, 0, 0, 0); return sorted.filter((m) => t(m) >= d.getTime()); }
    case 'time': return sorted.filter((m) => t(m) >= range.from && t(m) <= range.to);
    default: return sorted;
  }
}
